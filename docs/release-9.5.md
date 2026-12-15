# 红果短剧 9.5 发行记录

- 公开版本：`9.5`（内部 `9.5.0`，桌面构建 `9.5.1`），标签 `v9.5`，Release ID `482787053`
- 正式公开时间：`2026-12-15 14:55:01`（Asia/Shanghai），冻结源码 `46e0cd766ed25cfb96c34b11905394cf311c6111`
- 云端构建回执：Test `49482020712`、macOS arm64/x64 `49482096280`、Windows x64 `49482101213`（`build_only=true`）、Linux x64 AppImage `49482106379`（`build_only=true`）、Draft 直传 `49482996536`；共 12 份附件，`1,404,158,358` 字节。
- 发行方式：GitHub Actions 四平台云端构建（macOS arm64 未签名、macOS x64 未签名、Windows x64、Linux x64 AppImage），跳过云端平台验收测试，构建完成后直传 Draft 附件并公开。

## 本版修复（9.4 → 9.5）

1. **修复 #245（切换到沉浸刷剧菜单会自动退出全屏模式）**
   - `main.js` 的 `set-window-layout` 在 `mode === 'immersive'` 且窗口处于全屏时，不再退出全屏或重置窗口 bounds，仅关闭分集侧窗并切为 `landscape` 布局。
2. **修复 #246（9.4 读取收藏夹报 App 片源请求失败 HTTP 504）**
   - `src/native/account-session.js` 为只读账号请求增加 `fqnovel.com` 多边缘节点切换重试（HTTP 429/502/503/504 与超时；写操作绝不重试）；
   - `bookshelf_folder/list/v1/` 改用轻量参数（`count: 20, preview_items_limit: 0, has_detail: false`），`bookshelf_folder/detail/v1/` 初始 `limit: 20` 并在 504/超时时自动缩批重试；
   - 精确保留 19 位 `folder_id` 大整数；书架请求失败不再阻断收藏夹读取；
   - `src/components/OfficialFavorites.jsx` 在读取报错且结果为空时展示重试提示，不再误报收藏夹为空。
3. **修复 #247（UOS 端 AppImage 播放失败、一直转码/下载报 FFmpeg 错误及换系统 FFmpeg 后有声黑屏）**
   - `main.js` 的 `resolveFfmpeg` 在 Linux 下增加运行性探测缓存，若随包 `ffmpeg`/`ffprobe` 在 UOS 等旧 glibc 系统无法执行，自动回退系统可用版本，并在 `src/native/child-env.js` 中剥离 AppImage 的 `LD_LIBRARY_PATH`/`LD_PRELOAD` 污染；同时支持 `libopenh264` 作为系统无 `libx264` 时的兜底编码器；
   - `src/components/Player.jsx` 在 Linux 平台默认启用内置 WASM 软件解码（用户仍可手动切换），增强 0 帧有声黑屏检测，并在转码失败或黑屏时自动回退软件解码。
