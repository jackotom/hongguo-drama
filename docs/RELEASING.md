# 四平台发行规则（2026-11-17起）

- 后续正式Release提供macOS Apple Silicon arm64、macOS Intel x64、Windows x64、Linux x64 AppImage四平台附件，以及这些平台必要的更新清单、精确源码、对应媒体源码和SHA256。Docker、TV APK、手机APK不再发布。
- 四个平台仍共用公开版本、GitHub标签和一次Release。附件与必要验收齐备、远端大小和SHA256核对后，一次公开并设Latest。
- 每次发行页必须在附件列表前的醒目位置保留以下推荐；这是独立第三方项目，不计入本项目附件和平台验收：
  > **Android手机APK／Android TV版：** 请前往 [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) 下载。该项目独立维护；版本、兼容性与测试状态以该项目发布页为准，不计入本项目的四平台附件或验收。

# 云端构建与无公证直传规则（2026-12-07起，替代 2026-11-25 规则）

- 本项目以后不再执行 Apple Developer ID 签名、公证与装订；**四平台（macOS arm64、macOS x64、Windows x64、Linux x64 AppImage）全部由 GitHub Actions 云端虚拟机构建**（`macos.yml`、`windows.yml`、`linux.yml`），并由 `upload-cloud-assets.yml` 直接从 Actions 校验并上传到同一 Draft Release，不得经本机下载再中转。
- 云端上传工作流必须核对精确冻结源码 SHA、各平台 SHA256、Draft 状态并生成精确源码归档与总 `SHA256SUMS.txt`；失败时保留 Draft、修复并重跑。
- 发行页与 README 必须如实标注 macOS（未签名／未公证，附 `xattr -cr /Applications/红果短剧.app` 指引）与 Windows（未签名 EXE）状态；只有四平台附件、必要源码、更新清单和总 SHA256 全部齐备并核对通过后，才能一次公开并更新 Latest。禁止先公开部分平台。

# 9.1 云端发行目标

9.1 作为 9.0 之后的下一个公开版本，内部 `9.1.0`、桌面构建 `9.1.1`，标签 `v9.1`。本轮按用户要求使用临时构建分支上传当前代码，四平台全部由 GitHub Actions 构建；`main` 不更新，远端临时分支在构建完成后删除。macOS 与 Windows 均不签名、不公证。

本轮 Release 只主动上传 macOS arm64/x64、Windows x64、Linux x64 AppImage 二进制、更新清单和总 `SHA256SUMS.txt`，不主动上传应用源码或媒体对应源码包。GitHub 对 Tag 自动生成的源码归档属于平台功能，不作为手工上传附件。

# 9.0 历史正式发行

9.0 已于 2026-12-09 正式公开并设 Latest，内部 `9.0.0`、桌面构建 `9.0.1`，运行代码冻结 `6ea3af7be1edac4e0ddec6c6db8c1e9ee3a82179`。新增播放页关灯模式（#230，设置页默认关闭且勾选立即生效，顶栏置顶按钮左侧提供开关灯按钮、不拦截页面上下滚动、1 秒自动熄灭融入暗幕）与缓存时后台预转码（#230，单并发优先级队列低占用静默预转后续分集为 H.264，切集直接秒播）。四平台全部由 GitHub Actions 云端构建（macOS `#48229255228`、Windows `#48229259521`、Linux `#48229263928`）并由 `#48229867632` 直传，18 份附件核对通过。详见[9.0记录](release-9.0.md)。

