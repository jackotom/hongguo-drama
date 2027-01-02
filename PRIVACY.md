# Privacy Policy · 隐私政策

[简体中文](#隐私政策简体中文) · [English](#privacy-policy-english)

---

<a id="隐私政策简体中文"></a>

## 隐私政策（简体中文）

**适用项目：** 红果短剧桌面版（`hongguo-drama` / `hongguo-downloader`）  
**最后更新：** 2027-01-02

本政策基于本开源桌面客户端的实际代码行为编写，说明应用在您使用过程中如何处理、存储与传输数据。本项目由独立开发者开源维护，**不运营中心化的用户数据收集服务器，不内置广告 SDK、第三方统计分析、遥测（Telemetry）或自动崩溃上报服务**。

### 1. 本地持久化数据（含便携模式）

您在应用内产生的全部业务数据默认仅保存在您自己的本地设备中，不会上传至开发者：

- **存储内容**：观看记录与播放进度、本机短剧档案与本机收藏、下载任务队列与整剧合并记录、播放与界面偏好设置（主题、语言、快捷键、功能模块开关 `disabled_modules`）、自定义源配置、在线流/转码/弹幕缓存及本地运行日志。
- **典型本机存储位置**：
  - **macOS**：`~/Library/Application Support/hongguo-downloader/`
  - **Windows（安装版）**：`%APPDATA%\hongguo-downloader\`
  - **Windows（便携版）**：可执行程序同级目录下的 `data\` 文件夹（若该目录不可写，则自动回退至系统配置目录）
  - **Linux**：`~/.config/hongguo-downloader/`
- **本地敏感凭据保护**：账号登录态（`account-session.bin`）、网络代理密码及第三方 AI API Key 在系统支持时均通过操作系统安全存储 API（Electron `safeStorage`：macOS 钥匙串、Windows DPAPI、Linux libsecret）加密保存。若操作系统安全存储不可用（含 Linux `basic_text` 回退场景），账号登录态（`account-session.bin`）、代理密码与 AI API Key 均仅在当前运行会话的内存中保留，不会以明文落盘。

### 2. 可选的红果账号登录、云端同步与第三方片源

- **完全可选**：无需登录账号即可正常浏览片单、播放及下载。
- **红果账号与云端同步**：仅当您主动通过扫码、官方网页登录或手机号短信验证登录红果账号，或主动开启观看进度同步时，应用才会直接向红果官方接口发起通信，用于同步观看进度、读取/管理云端观看记录、官方收藏夹、追更、点赞、预约、站内消息，以及由您主动发起的评论或弹幕互动。账号凭据仅保存在您的本机设备中，绝不会发送给开发者。
- **可选第三方与海外片源**：当您主动启用其他内置来源（如西饭、河马、或桌面端可选的 DramaBox / ReelShort）或自行导入自定义片源时，网络请求由您的设备直接发往对应第三方服务；可选片源的独立网页登录会话同样仅保存在您的本地设备。

### 3. 可选的外部 AI 提供商与本机 Agent 桥接

- **仅主动触发**：仅在「播放诊断 → AI 自检修复」功能中由您自行配置并主动触发时启用，不会在后台静默向任何 AI 服务发送数据。
- **数据去向与脱敏**：
  - 若您选择本机 CLI Agent（如 Codex、Claude Code、Gemini CLI 等）或本地模型运行时（如 Ollama、LM Studio），请求仅在您本机处理；
  - 若您自行配置第三方 OpenAI 兼容接口地址与 API Key，诊断请求将由您的设备直接发往您指定的第三方 AI 提供商，受该提供商的隐私政策约束。
  - 生成诊断上下文时，应用会自动对本机路径、Cookie、Token 与密钥进行脱敏处理。
- **本机受控桥接**：若您手动开启本机 Agent 桥接，该服务仅监听本机回环地址 `127.0.0.1`，并启用一次性令牌与防 DNS 重绑定校验，不向公网暴露。

### 4. 更新检查、公告与签名取源策略包

- **公开只读请求**：在未关闭对应功能模块的前提下，检查新版本、拉取项目公开公告或更新官方 Ed25519 签名取源策略包时，应用仅向 GitHub Releases、GitHub Raw、jsDelivr CDN 或官方下载镜像站（`https://jaoktom.cv/`）发起必要的公开只读 HTTPS 请求，不附带用户身份标识、观看历史或个人文件信息。
- **社区策略分享（可选）**：仅在您主动点击查重或上传脱敏后的策略规则时，才会向策略中心发起对应请求。

### 5. 您的数据控制权与删除方式

您随时拥有本地数据的完全控制权：

- **应用内清理**：可随时在应用内移除观看记录、清空下载任务与合并记录、清理播放/转码/应用缓存、退出红果账号或第三方来源登录，也可在「设置 → 功能模块中心」关闭更新检查、公告、AI 诊断或账号等模块。
- **彻底删除本地数据**：卸载应用并删除上述本地配置目录（便携版直接删除程序目录中的 `data\` 文件夹）即可永久清除本机存储的全部记录与配置。
- **云端记录**：已同步至红果官方账号或其他第三方平台的数据受对应平台隐私政策约束，您可在应用内对应管理入口或官方 App 中删除。

### 6. 联系与政策修订

- 如对本隐私政策或数据实践有任何疑问或建议，请通过本仓库的 [GitHub Issues](https://github.com/jackotom/hongguo-drama/issues) 反馈（**切勿**在公开 Issue 中粘贴个人账号凭据、Cookie、Token 或代理密码）。
- 若应用功能变动导致数据处理方式调整，本文件将在仓库根目录同步更新并标注最新修订日期。

---

<a id="privacy-policy-english"></a>

## Privacy Policy (English)

**Application:** Hongguo Drama Desktop (`hongguo-drama` / `hongguo-downloader`)  
**Last Updated:** 2027-01-02

This Privacy Policy reflects the actual source-code behavior of this open-source desktop application. The project is independently maintained, **operates no centralized server to collect user personal data, and includes no analytics, telemetry, advertising SDKs, or automatic crash-reporting services**.

### 1. Local Persistent Data (Including Portable Mode)

All application data generated during normal use is stored exclusively on your local device and is never uploaded to the developer:

- **Stored Data**: Watch history and playback progress, local drama library and local favorites, download queue and series-merge history, playback and UI preferences (theme, language, shortcuts, enabled/disabled feature modules via `disabled_modules`), custom source definitions, stream/transcode/danmaku caches, and local runtime logs.
- **Local Storage Locations**:
  - **macOS**: `~/Library/Application Support/hongguo-downloader/`
  - **Windows (Installer)**: `%APPDATA%\hongguo-downloader\`
  - **Windows (Portable)**: `data\` folder next to the executable (falls back to the system profile directory if the portable directory is not writable)
  - **Linux**: `~/.config/hongguo-downloader/`
- **Protection of Sensitive Local Credentials**: Account session credentials (`account-session.bin`), proxy passwords, and third-party AI API keys are encrypted via the operating system's secure storage API (Electron `safeStorage`: macOS Keychain, Windows DPAPI, Linux libsecret) when available. If OS secure storage is unavailable (including Linux `basic_text` fallback), account session credentials (`account-session.bin`), proxy passwords, and AI API keys all remain in memory for the current session only and are never written to disk in plaintext.

### 2. Optional Hongguo Account Sign-In, Cloud Sync & Third-Party Sources

- **Strictly Optional**: Browsing, streaming, and downloading work without signing in.
- **Hongguo Account & Cloud Sync**: Only when you actively sign in (via QR code, official web login, or SMS verification) or enable cloud playback-progress sync does the application communicate directly with Hongguo's official APIs to sync playback progress, read or manage cloud watch history, official bookmark folders, follows, likes, reservations, inbox messages, and user-initiated comments/danmaku. Credentials remain stored locally on your device and are never transmitted to the developer.
- **Optional Third-Party & Overseas Sources**: If you enable other built-in sources or optional overseas sources, or import custom sources, network requests go directly from your device to those respective services. Isolated web login sessions for optional sources are stored locally on your device only.

### 3. Optional External AI Providers & Local Agent Bridge

- **Explicitly User-Initiated**: Used solely in *Playback Diagnostics → AI Self-Check Repair* when you configure an engine and trigger diagnosis yourself. No data is sent to any AI service automatically in the background.
- **Destination & Redaction**:
  - When using a local CLI agent or local model runtime (such as Ollama or LM Studio), diagnostic processing stays on your local machine.
  - When you configure a third-party OpenAI-compatible API endpoint and your own API key, diagnostic requests are sent directly from your device to your chosen third-party provider and are subject to that provider's privacy policy.
  - Diagnostic prompts automatically redact local file paths, cookies, tokens, and secrets before transmission.
- **Local Controlled Bridge**: When manually enabled, the local Agent bridge binds strictly to loopback (`127.0.0.1`) with one-time bearer tokens and anti-DNS-rebinding verification, and is never exposed to public networks.

### 4. Update Checks, Announcements & Signed Source Policy Packs

- **Public Read-Only Requests**: When the corresponding feature module is enabled, checking for application updates, fetching public project announcements, or updating Ed25519-signed source policy packs sends only public read-only HTTPS requests (to GitHub Releases, GitHub Raw, jsDelivr CDN, or the official download mirror at `https://jaoktom.cv/`). No personal identifiers, watch history, or local file lists are transmitted.
- **Optional Community Strategy Sharing**: Checking for duplicate strategy rules or uploading a sanitized rule occurs only when you explicitly initiate that action.

### 5. Data Control, Retention & Deletion

You retain full control over your local data at all times:

- **In-App Controls**: You may remove watch history items, clear download or merge history records, clear playback/transcode/application caches, sign out of connected accounts, or disable modules (such as updates, announcements, AI diagnostics, or account features) in **Settings → Module Center**.
- **Complete Local Removal**: Uninstalling the application and deleting its local data directory (or the `data\` folder in Portable Mode) permanently deletes all locally stored settings and records.
- **Third-Party Cloud Data**: Any records you chose to sync to Hongguo or other third-party platforms are governed by those platforms' own privacy policies and can be deleted via the in-app management controls or the respective official apps.

### 6. Contact & Policy Changes

- For privacy-related questions, requests, or feedback, please open an issue at [GitHub Issues](https://github.com/jackotom/hongguo-drama/issues) (**never** include personal credentials, cookies, tokens, or proxy passwords in public issues).
- Any material updates to data handling will be documented in this `PRIVACY.md` file with an updated revision date.
