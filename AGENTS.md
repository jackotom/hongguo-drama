# 红果短剧项目规则

## 版本号与下载引导

- **版本号递增（2027-01-02起永久三段式规范）**：自 `10.8.0` 起对外版本统一按 `+0.0.1` 递增并配合逢 9 进 1（如 `10.7.9` → `10.8.0` → `10.8.1` → … → `10.8.9` → `10.9.0`），**全链路一律完整保留三段式 `X.Y.Z`（Tag `v10.8.0`、Release 标题、全部附件文件名、`latest*.yml`、`SHA256SUMS.txt`、R2、`jaoktom.cv` 及软件界面展示），严禁省略末尾 `.0`**。
- **下载页与更新引导（2026-12-21起）**：统一引导前往 `https://jaoktom.cv/`（GitHub Pages `jackotom.github.io` + Cloudflare R2 镜像 + GitHub Release 备用），覆盖发版说明、公告、Issue 回复及软件内手动下载跳转。

## GitHub 推送文件历史统一（2026-12-11 / 2026-12-16 长期规则）

- 每次向 GitHub 推送，必须让仓库文件列表的全部已跟踪文件显示同一次最终版本提交。
- **最终提交标题固定格式**：`<版本>（修复已知问题）`（如 `9.8（修复已知问题）`），不得改为其他文案。
- **执行方式**：先提交并验证全部内容改动；再对全部已跟踪普通文件做两次仅 filemode 的提交（先反向切换 mode，再恢复原 mode 并用固定标题）；最终源码与 mode 须与内容提交完全一致，普通 push（禁 force），推完回读远端分支 SHA 与提交范围。禁止改文件内容、造空差异或遗留临时权限变化。

## 四平台全云端构建、发布与验收（2026-12-07 / 2026-12-11 现行规则）

- **四平台范围**：macOS arm64、macOS x64、Windows x64、Linux x64 AppImage；Docker、TV APK、手机 APK 不列入后续 Release 附件或发布门槛（门槛见 `docs/RELEASING.md`）。
- **不再签名公证**：以后不再进行 Apple Developer ID 签名与公证。发行说明与 README 须如实标注 macOS/Windows 为未签名／未公证版，保留 `xattr -cr /Applications/红果短剧.app` 首次打开指引。
- **全云端直传**：四平台统一由 GitHub Actions（`macos.yml`、`windows.yml`、`linux.yml`）构建，经 `upload-cloud-assets.yml` 直接校验并上传到同一个 Draft Release；禁止下载云端大文件到本机再上传。云端直传前核对冻结源码 SHA、平台 SHA256 与 Draft 状态；四平台产物、更新清单与总 SHA256 齐备并核对前，不得公开 Release 或更新 Latest。
- **验收边界（2026-12-11起）**：四平台云端构建成功后直接上传 Draft 附件（Win/Linux 走 `build_only=true`），不再执行下载、播放、安装、重装、旧版升级等平台验收；Test、构建身份、产物完整性、校验材料及 macOS 主程序/Helper/SDK helper 的 JIT entitlements 仍保留。
- **Release 正文附件推荐区（醒目位置，置于附件列表前）**：
  > **Android手机APK／Android TV版：** 请前往 [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) 下载。该项目独立维护；版本、兼容性与测试状态以该项目发布页为准，不计入本项目的四平台附件或验收。

## 对外回复方式（2026-11-07起）

- 对外回复及 GitHub Issue／PR 评论严禁携带“使用 ChatGPT Codex 连接器”等连接器署名或提示；优先用无附加标记的方式（如本机 `gh` CLI），无法确认时先留草稿说明限制。对外写入须有明确授权。

## 依赖审计与模块约束（2026-11-18）

- 发行前按需运行 `npm audit`，先跑不带 `--force` 的 `npm audit fix` 再逐项评估；**禁止直接 `npm audit fix --force`**（会降级 `electron-builder` 并导致 Vite/esbuild peer 冲突回归）。
- 不为 `src/localLibrary.js` 告警在根 `package.json` 加 `"type": "module"`（主进程/preload/native 为 CommonJS；需消告警另改 `.mjs` 并跑测）。

## 视频测试素材与来源边界

- 如需做视频播放/画中画/连播/自动删除实测：须在红果短剧随机真实下载素材（禁彩条/测试图），**全程静音**，使用独立测试资料与下载目录（不碰正式账号/记录），记录来源步骤且禁写登录凭据或签名媒体 URL。
- **来源边界**：严禁接入黄果或其他色情内容来源（#106 不采纳）。

## 历史发行归档

- 4.5 至 9.9.2 历次发行回执及早期构建/验收过渡规则已归档至 `docs/release-history.md`。
