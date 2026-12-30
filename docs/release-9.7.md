# 红果短剧 9.7 发行记录

- 公开版本：`9.7`（内部 `9.7.0`，桌面构建 `9.7.1`），标签 `v9.7`，Release ID `484295250`
- 正式公开时间：`2026-12-16 14:16:46`（Asia/Shanghai），冻结源码 `921d9434e41e137456481ba4e27961562e66fd4f`
- 云端构建回执：Test `49724890823`、macOS arm64/x64 `49724893608`、Windows x64 `49724898563`（`build_only=true`）、Linux x64 AppImage `49724903636`（`build_only=true`）、Draft 直传 `49726031497`；共 12 份附件，`1,405,259,211` 字节。
- 发行方式：GitHub Actions 四平台云端构建（macOS arm64 未签名、macOS x64 未签名、Windows x64、Linux x64 AppImage），Windows / Linux 按规则使用 `build_only=true`，构建完成后直传 Draft 附件并公开。

## 本版更新（9.6 → 9.7）

1. **修复部分短剧中间集数清晰度自动掉档问题（#249）**
   - 调整 `auto` 默认选流优先级为“分辨率优先，同分辨率再优先 H.264”，避免某集仅有 `720P H.264 + 1080P HEVC` 时被误降级为 720P；用户主动选择「老电脑（H.264 优先）」时仍通过 `preferH264` 保留 H.264 优先并与默认缓存隔离。
   - 跨源追 1080P：当首个片源（如 `openhongguo`）仅返回低于目标画质的流时，暂存最高可用低画质并继续查询后续片源（`sdk` / `app`），全部来源均无 1080P 时再回退，不再多余请求官网 360P 兜底。
   - App 源 `inline` 仅 720P 时尝试 `fallback_api`（切换 `codec_type`）严格补拉 1080P，失败时回退保留 `inline` 720P；补齐 `auto` 模式下 `width` / `height` 尺寸透传。
