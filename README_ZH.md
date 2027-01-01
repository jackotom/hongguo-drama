<p align="center">
  <img src="build/icon.png" alt="红果短剧桌面版图标" width="104" height="104">
</p>

<h1 align="center">红果短剧 · 桌面版</h1>

<p align="center">
  <strong>一个桌面应用，完成找剧、沉浸刷剧、AI 自检修复、账号同步、多线程下载与整剧合并。</strong>
</p>

<p align="center">
  原生聚合红果、西饭、河马、海外短剧与自定义播放源，覆盖 <strong>macOS</strong>、<strong>Windows</strong> 与 <strong>Linux</strong>。<br>
  内置本机 SQLite 持久化、可选红果账号云端同步、签名动态取源策略与一键 AI 播放修复。
</p>

<p align="center">
  <a href="https://jaoktom.cv/"><img alt="进入官网高速下载 (jaoktom.cv)" src="docs/assets/btn-download-site-zh.svg" height="54"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="进入 GitHub 附件页" src="docs/assets/btn-download-github-zh.svg" height="54"></a>
</p>

<p align="center">
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="最新公开版本" src="https://img.shields.io/github/v/release/jackotom/hongguo-drama?style=flat-square&color=c8383d"></a>
  <img alt="四平台支持" src="https://img.shields.io/badge/platforms-Mac_arm64_%2F_x64_%C2%B7_Win_x64_%C2%B7_Linux_x64-4b5563?style=flat-square">
  <img alt="AI 自检修复与策略中心" src="https://img.shields.io/badge/AI-%E8%87%AA%E6%A3%80%E4%BF%AE%E5%A4%8D_%2B_%E7%AD%96%E7%95%A5%E4%B8%AD%E5%BF%83-2f6f62?style=flat-square">
  <img alt="本机 SQLite 与可选云端同步" src="https://img.shields.io/badge/data-%E6%9C%AC%E6%9C%BA_SQLite_%2B_%E5%8F%AF%E9%80%89%E4%BA%91%E5%90%8C%E6%AD%A5-55746b?style=flat-square">
  <a href="LICENSE"><img alt="GPL-3.0 许可证" src="https://img.shields.io/badge/license-GPL--3.0-555555?style=flat-square"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="README_VI.md">Tiếng Việt</a>
</p>

<p align="center">
  <a href="#下载与安装"><strong>下载与安装</strong></a> ·
  <a href="#10x-核心亮点">核心亮点</a> ·
  <a href="#界面实拍">界面实拍</a> ·
  <a href="#快速上手与快捷键">快捷键</a> ·
  <a href="#nas--docker-网页版">NAS / Docker</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="#构建与开发">构建与源码</a> ·
  <a href="PRIVACY.md">隐私政策</a> ·
  <a href="https://github.com/jackotom/hongguo-drama/issues">反馈问题</a>
</p>

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-discover.webp" alt="红果短剧 v10.4.1 发现短剧界面" width="100%">
</p>
<p align="center">
  <sub><strong>macOS v10.4.1 实拍</strong> — 浅暖影音资料库界面，内置「新剧」分类与五大热播榜，打开即可浏览、追剧或下载。</sub>
</p>

---

## 下载与安装

> [!IMPORTANT]
> ### 点击下方入口下载最新版
> - **推荐 · 官网高速下载页：** **[https://jaoktom.cv/](https://jaoktom.cv/)** *（Cloudflare R2 国内镜像加速 + 四平台分步引导）*
> - **备用 · GitHub 最新附件页：** **[进入最新 Release 附件页](https://github.com/jackotom/hongguo-drama/releases/latest)** · [全部历史版本与更新日志](https://github.com/jackotom/hongguo-drama/releases) *（含总校验文件 `SHA256SUMS.txt`）*

四平台安装包统一由 GitHub Actions 云端构建并直传发行页（未签名／未公证；Release 不主动附带源码包）：

| 平台 | 下载入口 | 安装包类型与说明 |
|---|---|---|
| **Apple 芯片 Mac**（M1–M4，macOS 13+） | **[官网下载](https://jaoktom.cv/)** · [GitHub 附件](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP`（`mac-arm64`），未签名／未公证；支持应用内自替换更新 |
| **Intel Mac**（x64，macOS 13+） | **[官网下载](https://jaoktom.cv/)** · [GitHub 附件](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP`（`mac-x64`），未签名／未公证；支持应用内自替换更新 |
| **Windows x64** | **[官网下载](https://jaoktom.cv/)** · [GitHub 附件](https://github.com/jackotom/hongguo-drama/releases/latest) | `NSIS 安装版` / `单文件便携 EXE` / `目录直跑便携 ZIP`（支持应用内自动更新），EXE 未签名 |
| **Linux x64** | **[官网下载](https://jaoktom.cv/)** · [GitHub 附件](https://github.com/jackotom/hongguo-drama/releases/latest) | `AppImage`，内置 WASM 软解兜底与随包 FFmpeg 运行性探测 |

上游片源仍可能出现限流、404、仅预览、空响应或 CDN 超时，软件不承诺所有内容永久可播。

> **Android手机APK／Android TV版：** 请前往 [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) 下载。该项目独立维护；版本、兼容性与测试状态以该项目发布页为准，不计入本项目的四平台附件或验收。

### 首次启动与系统提示

> [!WARNING]
> **macOS 用户必看（未签名／未公证版）**
>
> **Apple 芯片（arm64）** 与 **Intel 芯片（x64）** 安装包均为 GitHub Actions 云端构建的**未签名、未公证版本**。首次打开时 macOS 会提示 **「“红果短剧”已损坏，无法打开」** 或 **「无法验证开发者」**，这并不代表文件真的损坏：
>
> 1. 打开下载的 `.dmg`，将 **红果短剧.app** 拖入 **应用程序（Applications）**。
> 2. 打开 **终端（Terminal）**，执行：
>    ```sh
>    xattr -cr /Applications/红果短剧.app
>    ```
> 3. 回到「应用程序」双击 **红果短剧**。若仍提示无法验证开发者，请到 **系统设置 → 隐私与安全性** 点击 **仍要打开**。

| 平台 | 首次启动方式 |
| --- | --- |
| **Windows** | 安装版与便携版 EXE 均未签名；如遇 Microsoft Defender SmartScreen 蓝色拦截提示，点击 **「更多信息」→「仍要运行」** 即可。 |
| **Linux** | 给 AppImage 添加可执行权限后运行：`chmod +x hongguo-downloader-*-linux-x64.AppImage && ./hongguo-downloader-*-linux-x64.AppImage` |

---

## 10.x 核心亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>AI 自检修复 &amp; 本机 Agent 桥接</h3>
      <ul>
        <li><strong>多轮自主探测：</strong>「播放诊断」支持一键 <strong>AI 自检修复</strong>，自动调用上游接口探测、轮换设备指纹并完成沙盒真流验收，界面实时展示每轮排查轨迹。</li>
        <li><strong>主流引擎全兼容：</strong>自动检测本机 CLI Agent（<code>Codex</code> / <code>Claude Code</code> / <code>Antigravity CLI</code> / <code>Gemini CLI</code> / <code>OpenCode</code>）、本地模型（<code>Ollama</code> / <code>LM Studio</code>）及 DeepSeek、硅基流动、通义千问、豆包、Kimi、智谱 GLM、OpenRouter、Gemini、OpenAI 等兼容 API（Key 经系统加密保存）。</li>
        <li><strong>安全边界可控：</strong>提供仅监听 <code>127.0.0.1</code> 的本机受控桥接（一次性令牌 + 反跨站/反 DNS 重绑定），诊断上下文自动脱敏；候选策略须经沙盒试播与用户确认才作为本地临时覆盖应用，随时可一键还原官方策略。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>动态取源策略 &amp; 社区策略中心</h3>
      <ul>
        <li><strong>签名热更新：</strong>官方动态策略采用 Ed25519 签名校验，仅更新结构化请求入口与字段，绝不执行远程脚本，启动及每 6 小时自动检查。</li>
        <li><strong>自定义 v2 路由：</strong>支持配置公网 HTTPS 路由与 <code>extract</code> 响应提取规则，内置防 SSRF 与私网/回环地址拦截。</li>
        <li><strong>多方式导入分享：</strong>支持一键复制脱敏提示词给外部 AI、<code>hongguo-drama://</code> 协议直达导入、本地 JSON 导入导出、指纹查重以及社区策略中心上传分享。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>旗舰播放器 &amp; 沉浸刷剧</h3>
      <ul>
        <li><strong>「多集合一」无缝连播：</strong>按剧自由设定每 <em>N</em> 集组成一个大集，兼容分集连续音画拼接与音频平滑过渡，彻底告别百集超短剧切集停顿与爆音。</li>
        <li><strong>原生高清与防卡死：</strong>官方 App 多节点竞速、命中 ByteVC2 时自动请求原生 HEVC/H.264 高清流、兜底转码 45 秒进度停滞看门狗、本地分块 LRU 流缓存、后续 2 集预取 + 后台 H.264 预转码、WebCodecs + WASM HEVC 双软解自动回退。</li>
        <li><strong>极致刷剧细节：</strong>沉浸刷剧 5 种画面铺放模式（含实时同源虚化氛围铺满）、锁定本剧开关、官方 PNG 弹幕表情、长按空格纯净 2× 倍速、按剧跳过片头片尾、关灯模式与 Anime4K 2× 画质增强。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>全网找剧、新剧榜与多源扩展</h3>
      <ul>
        <li><strong>国内多源统一检索：</strong>默认聚合 <strong>红果</strong>（支持全新「新剧」分类与综合/新剧/真人/漫剧/AI 五大热播榜 + 摇一摇）、<strong>西饭</strong>、<strong>河马</strong>，支持分享链接 / ID 解析与上下季检索。</li>
        <li><strong>海外短剧源（桌面端可选）：</strong>支持按需开启 <strong>DramaBox</strong> 与 <strong>ReelShort</strong>，自动跟随代理；支持本机隔离官网登录以观看本人已解锁正版内容（内置防封号风险提示，不破解付费墙）。</li>
        <li><strong>自定义播放源生态：</strong>支持本地文件、公网订阅链接与粘贴列表批量导入导出，自动兼容苹果 CMS V10 XML 与 HLS 长视频流式播放。</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>多线程下载、显卡加速与弹幕合并</h3>
      <ul>
        <li><strong>高速队列与按分辨率筛选：</strong>多线程分块 Range 并发下载与 CDN 故障自动切换；下载管理支持按分辨率筛选、清晰度偏好与同剧编码统一开关。</li>
        <li><strong>显卡加速转码与整剧合并：</strong>支持 Mac VideoToolbox、Windows NVIDIA NVENC / AMD AMF、Linux NVENC 硬件编码加速；提供智能快速合并与 H.264 兼容合并，自动提示缺集。</li>
        <li><strong>离线弹幕与断链恢复：</strong>支持离线弹幕/评论 sidecar 单独导出或随整剧同步合并、一键扫描重连移动/改名后的本地视频。</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>账号云同步、灵动窗口与 NAS 网页版</h3>
      <ul>
        <li><strong>红果账号云端同步：</strong>支持手机号短信登录、云端观看进度与记录同步（单条/批量管理）、官方收藏夹增删改与移动、我的点赞/预约/消息、发表评论弹幕与关注创作者。</li>
        <li><strong>灵活桌面形态：</strong>横竖屏一键切换、窗口置顶、透明度与鼠标穿透、隐身小窗、系统画中画、关闭最小化到托盘、播放防休眠、PNG 截图、简/繁/英三语切换。</li>
        <li><strong>NAS / Docker 网页版：</strong>源码内置 <code>server/</code> 与 <code>compose.yaml</code>，新版支持账号密码 + 7 天 HttpOnly 会话 Cookie 与 <code>HONGGUO_TOKEN</code> 双模式登录。</li>
      </ul>
    </td>
  </tr>
</table>

---

## 界面实拍

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-immersive.webp" alt="红果短剧 v10.4.1 沉浸刷剧界面" width="100%">
</p>
<p align="center">
  <sub><strong>沉浸刷剧</strong> — 全幅铺满画面、红果官方 PNG 弹幕表情、1080P 画质标识、锁定本剧、5 种画面铺放模式、关灯与倍速控制。</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-diagnostics.webp" alt="播放诊断与 AI 自检修复" width="100%"><br>
      <sub><strong>播放诊断 &amp; AI 自检修复</strong><br>一键 AI 自检修复与引擎切换、WebCodecs/WASM 软解设置、回环代理/防火墙/断链重连/切换设备指纹与签名策略更新。</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-account.webp" alt="红果账号与云端同步" width="100%"><br>
      <sub><strong>红果账号 &amp; 云端同步</strong><br>观看进度自动上报、云端观看记录管理、收藏与上新、我的点赞、预约与消息统一聚合。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-trending.webp" alt="热播推荐与新剧榜" width="100%"><br>
      <sub><strong>热播推荐 &amp; 新剧榜</strong><br>支持热播总榜、新剧榜、真人短剧、漫剧、AI 短剧与摇一摇，一键切换来源与官网/App 目录线路。</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-settings.webp" alt="软件设置与镜像更新" width="100%"><br>
      <sub><strong>软件设置 &amp; 镜像更新</strong><br>后续 2 集预取、后台预转码、关灯模式、播完自动检索下一季、鼠标穿透快捷键，以及官网镜像加速一键更新弹窗。</sub>
    </td>
  </tr>
</table>

---

## 快速上手与快捷键

### 四步快速上手

1. 进入 **「软件设置」**，选择并保存下载目录。
2. 在 **「发现短剧」**、**「热播推荐」** 或 **「沉浸刷剧」** 中挑剧，或通过 **「搜索短剧」** 输入剧名、分享链接、剧集 ID。
3. 打开剧集即可在线秒播（长篇百集短剧可在播放器开启 **「多集合一」**），也可批量加入 **「下载管理」** 并合并整剧 MP4。
4. 若遇片源变动、黑屏或卡顿，点击侧边栏 **「播放诊断」** 运行 **一键诊断** 或 **AI 自检修复**。

### 播放与全局快捷键

| 按键 | 功能 |
|---|---|
| `空格`（短按） | 播放 / 暂停 |
| `空格`（长按） | 临时纯净 `2×` 倍速播放（自动隐藏控制栏，松开恢复） |
| `←` / `→` | 快退 / 快进 5 秒 |
| `↑` / `↓` | 上一集 / 下一集（沉浸刷剧未锁定时切换剧集，锁定时切换本剧分集） |
| `A` | 开启 / 关闭自动连播 |
| `S` / `D` | 按设定步长减速 / 加速（默认 `0.25×`，范围 `0.25×–4×`） |
| `F` | 切换全屏 |
| `Esc` | 退出竖屏填满窗口状态，或关闭当前菜单 / 弹窗 |
| `Cmd/Ctrl + Shift + T` | 鼠标穿透全局开关（可在设置中切换预设并与老板键避冲突） |

以上播放快捷键与 `S` / `D` 调速步长均可在 **「软件设置 → 播放快捷键」** 自定义修改、检测冲突或恢复默认。

<details>
<summary>展开查看完整内置来源、播放器细节与功能边界</summary>

### 1. 内置与自定义来源边界

| 来源 | 支持能力 | 当前边界 |
|---|---|---|
| **红果短剧**（默认开启） | 分类（真人剧 / 新剧 / 漫剧 / AI 剧 / 漫画）、五大热播榜、搜索、分享链接与 ID 解析、沉浸刷剧、官方账号同步、可用分集播放与下载 | 漫画为图文内容不可视频播放；片源、清晰度与可用集数取决于上游实际返回。 |
| **西饭短剧**（默认开启） | 独立目录、题材、分页、搜索、已开放分集播放与下载 | 锁定分集保持锁定标记并跳过。 |
| **河马短剧**（默认开启） | 官网目录、题材、分页、搜索、完整分集列表、免费分集播放与下载 | 收费或状态不明的分集保持锁定，不提供解锁。 |
| **DramaBox / ReelShort**（桌面端默认关闭） | 搜索、分集列表、公开免费集播放，支持本机隔离官网登录观看个人已解锁内容 | 访问自动跟随系统或自定义代理；ReelShort 仍为实验来源。严禁使用会员账号高频批量抓取下载，避免触发平台风控封号。 |
| **自定义播放源** | 支持本地 JSON、公网订阅链接与粘贴列表批量导入导出；兼容苹果 CMS V10 XML 与 HLS 流式播放 | 导入内置防 SSRF 与流式大小限制。 |

### 2. 播放、缓存与兼容解码细节

- **多集合一**：在播放器按剧开启后，可将每 N 集拼合为一个连续播放单元，兼容分集保留原视频帧并平滑对齐音频，减少切集停顿和爆音，并同步换算单集进度与时间轴弹幕。
- **多节点竞速与 ByteVC2 换流**：默认按 `app_race → app → web` 调度；当命中 ByteVC2 编码且存在备用接口时，优先尝试换取原生 HEVC/H.264 高清流；兜底转码自带 45 秒进度停滞看门狗。
- **软解与画质增强**：硬解黑屏或花屏时自动在 WebCodecs 与 WASM HEVC 双软解间回退；画质增强支持原画、可调锐化与 Anime4K CNNx2M 2×（适合动漫 ≤1080p，真人画面可能偏平滑）。
- **画面铺放模式**：沉浸刷剧与播放器提供适应窗口、铺满画面、拉伸铺满、实时同源虚化氛围铺满、保持宽度 5 种模式，按剧记忆。
- **离线数据与本地存储**：业务数据统一落盘本机 `node:sqlite` 数据库（含 WAL 损坏自愈与离线待同步队列），支持在「我的剧库」清理在线缓存、转码缓存或按需开启「看完自动删除」。

</details>

---

## NAS / Docker 网页版

> [!NOTE]
> 自四平台发行规则起，Docker 镜像**不再**作为 GitHub Release 附件发布；完整服务端（`server/`）、[`Dockerfile`](Dockerfile) 与 [`compose.yaml`](compose.yaml) 均随仓库源码一并提供，可直接自建部署到 NAS 或 Linux 服务器。

支持 **账号密码 + 7 天 `HttpOnly; SameSite=Strict` 会话 Cookie**、`HONGGUO_TOKEN` 或双模式并存（含退出轮换防会话复活、`Basic` 鉴权与 IP 失败限流）：

```sh
# 1. 从源码构建本地镜像
docker build -t hongguo-drama:local .

# 2. 配置登录凭据（账号密码至少 8 位，或配置 32–256 位 HONGGUO_TOKEN）
export HONGGUO_USER="admin"
export HONGGUO_PASSWORD="your-strong-password"
export HONGGUO_DOWNLOADS="/path/to/your/nas/downloads"

# 3. 启动服务（按需将 compose.yaml 中的 image 改为 hongguo-drama:local）
docker compose up -d
```

---

## 常见问题

### 播放报错、黑屏有声或一直卡在转码进度怎么办？

直接点左侧栏 **「播放诊断」**：
1. 先点 **「一键诊断」** 检查回环代理（异常 `127.0.0.1` 拦截可一键修复）、FFmpeg 与本地数据库；
2. 尝试切换 **软解后端**（WebCodecs / WASM）或点击 **「切换设备指纹」** 清空受限缓存；
3. 若上游接口变动导致全线取源异常，配置好本机 AI Agent（如 Codex / Claude Code / Ollama）或 DeepSeek 等 API 后点击 **「AI 自检修复」**，让 AI 自动多轮探测并在沙盒验证可用的临时策略，也可前往策略中心导入社区策略。

### 为什么有些分集锁定、加载失败或清晰度不同？

片源、分辨率与可用范围完全由上游来源决定；西饭锁定集、河马收费或状态不明集会保留锁定，应用不绕过付费墙或广告解锁接口。

### 视频、设置与本地数据库存在哪里？

下载视频存放在你设置的下载目录中（按来源与剧名分目录组织）。应用配置、SQLite 数据库与观看记录默认位于：

- **macOS：** `~/Library/Application Support/hongguo-downloader/`
- **Windows 安装版：** `%APPDATA%\hongguo-downloader\`
- **Windows 便携版：** 程序所在目录同级的 `data\` 文件夹（单文件便携 EXE 与目录直跑便携 ZIP 一致）
- **Linux：** `~/.config/hongguo-downloader/`

### 应用内更新与 Windows 便携版升级注意什么？

- 点击左侧栏 **「检查更新」** 可直接通过 **[官网镜像](https://jaoktom.cv/)** 或 GitHub Release 获取新版；macOS 未签名版、Windows 安装版及 **Windows 目录直跑便携 ZIP** 均支持应用内自动更新。
- 手动替换 Windows 便携版时，请先完全退出运行中的程序，并保留同目录的 `data\` 文件夹（切勿只打开新目录的 EXE 而丢弃旧 `data\`，否则看不到历史记录）。

### 如何切换界面语言或反馈问题？

- 界面默认跟随系统语言（支持简体中文、繁體中文、English），可随时在 **「软件设置 → 语言」** 手动切换，托盘菜单同步生效。
- 反馈问题请前往 [Issues](https://github.com/jackotom/hongguo-drama/issues)，附上**版本号、操作系统与芯片架构、片源、复现步骤和报错信息**（提交截图与日志前请隐去账号 Cookie、API Key、代理凭据和个人路径）。

---

## 构建与开发

应用基于 **Electron + React + Node.js** 构建（需要 **Node.js 22.12+**）。

```sh
git clone https://github.com/jackotom/hongguo-drama.git
cd hongguo-drama
npm ci
npm run dev
```

<details>
<summary>展开查看多平台打包命令与 FFmpeg / x264 GPLv3 对应源码说明</summary>

### macOS 打包

构建需准备 Node.js **22.12+**、Apple Command Line Tools、`pkg-config`、`make`、`git`、`curl`：

```sh
npm run build:mac
```

- 在 Apple Silicon 上默认构建 `arm64` 与 `x64` 双架构（Intel 机器可先运行 `node scripts/setup-ffmpeg-mac.js x64 && npm run build:react`，再执行 `npx electron-builder --mac dmg zip --x64 --publish never`）。
- 本地构建默认使用 ad-hoc 签名；四平台正式包统一由 GitHub Actions 云端工作流构建并直传发行页，完整流程与 Windows / Linux 构建说明见 **[docs/RELEASING.md](docs/RELEASING.md)**。

| 用途 | 命令或产物路径 |
|---|---|
| 开发模式 | `npm run dev` |
| 运行测试 / 静态检查 | `npm test` / `npm run lint` |
| 仅生成 Mac 应用目录 | `npm run build:mac:dir` |
| 构建 Mac DMG / ZIP | `npm run build:mac` |
| 构建 Windows 安装版 / 便携版 | `npm run build:installer` / `npm run build:portable` / `npm run build:zip` |
| 构建 Linux AppImage | `npm run build:linux` |

### FFmpeg 的准确对应源码（GPLv3）

Mac 包内置 FFmpeg / FFprobe 基于 **FFmpeg 9.0.2** 与 **x264 `b35605ace3ddf7c1a5d67a2eb553f034aef41d55`** 未修改源码编译，采用 **GPLv3-or-later**，仅静态链接 x264 并保留 VideoToolbox，未启用 `nonfree`；动态依赖仅为 macOS 系统库。

- [FFmpeg 来源、源码校验值与构建说明](build/ffmpeg/MACOS-NOTICE.txt)
- [准确版本与构建配置](build/ffmpeg/MACOS-VERSIONS.txt)
- [FFmpeg 源码构建脚本](scripts/build-ffmpeg-source-mac.sh)
- [FFmpeg GPLv3 许可全文](build/ffmpeg/MACOS-LICENSE.txt) · [x264 许可全文](build/ffmpeg/MACOS-X264-LICENSE.txt)

FFmpeg 二进制不提交到 Git；重新分发编译包时，请按 GPL 要求同时提供完整对应源码及构建材料。

</details>

---

## 免责声明

本项目是由个人开发者独立维护的非官方客户端，仅供学习研究与个人技术交流，与红果短剧及其运营主体不存在隶属、合作、代言或官方授权关系。项目中提及的第三方名称与商标仅用于说明适配对象，不代表相关权利人的认可或背书。

- **第三方接口与内容**：本项目通过红果及相关第三方接口获取内容，接口及相关服务由对应平台控制。视频、图片、文字等内容的著作权及其他权利归各自权利人所有；本项目的开源许可证仅适用于对应代码，不构成对任何第三方内容、服务或账号的使用授权。
- **使用边界**：使用者应自行遵守适用法律法规、平台服务条款及权利人的授权要求，不得利用本项目绕过付费、访问权限或其他保护措施，也不得进行未经授权的内容下载、复制、传播、商业经营或其他侵权行为。“学习研究”不免除使用者应承担的相关义务与责任。
- **服务与账号风险**：第三方接口可能随时变更、限制或停止服务，本项目不保证内容的准确性、完整性、可用性或持续维护。使用非官方客户端可能出现播放失败、数据同步异常或账号访问受限，请自行评估后使用。
- **责任范围**：本项目按现状提供，不作额外保证。在适用法律允许的范围内，开发者不对因使用或无法使用本项目造成的损失承担责任；本声明不排除或限制依法不能免除的责任。
- **权利反馈**：如权利人认为本项目涉及侵权或不当使用，请通过 [Issue](https://github.com/jackotom/hongguo-drama/issues) 提交相关说明和权属依据。维护者将在核实后及时处理，包括移除相关内容或停用相关功能。请勿在公开反馈中提交账号凭据或其他敏感信息。

---

## 贡献与致谢

感谢每一位提交代码、定位疑难 Bug 与提出好点子的社区贡献者！完整历史贡献记录与全部问题反馈名单详见 **[CONTRIBUTORS.md](CONTRIBUTORS.md)**。

### 近期核心社区贡献

| 贡献者 | 贡献内容 |
|---|---|
| **[@Wong-Harry](https://github.com/Wong-Harry)** | [PR #299](https://github.com/jackotom/hongguo-drama/pull/299) — NAS Web/API 新增账号密码 + 7 天 HttpOnly 会话 Cookie 登录，兼容 `HONGGUO_TOKEN` 双模式 |
| **[@xixu-me](https://github.com/xixu-me)** | [PR #293](https://github.com/jackotom/hongguo-drama/pull/293) — 校准 macOS `CFBundleVersion` 一致性，修复 Homebrew Cask 升级判定 |
| **[@Tsing-duan](https://github.com/Tsing-duan)** | [PR #288](https://github.com/jackotom/hongguo-drama/pull/288)、[PR #289](https://github.com/jackotom/hongguo-drama/pull/289)、[PR #259](https://github.com/jackotom/hongguo-drama/pull/259) — 播放器「多集合一」连续音画无缝拼接播放与磁盘 H.264 缓存复用 |
| **[@whieeeeee](https://github.com/whieeeeee)** | [PR #272](https://github.com/jackotom/hongguo-drama/pull/272)–[#274](https://github.com/jackotom/hongguo-drama/pull/274)、[#276](https://github.com/jackotom/hongguo-drama/pull/276)–[#279](https://github.com/jackotom/hongguo-drama/pull/279) — 长按空格纯净 2× 倍速、倍速弹出面板、HDR 闪动与观看进度修复 |
| **[@tenyi](https://github.com/tenyi)** | [PR #225](https://github.com/jackotom/hongguo-drama/pull/225)、[PR #258](https://github.com/jackotom/hongguo-drama/pull/258) — 繁體中文（台灣）完整本地化、macOS 多语系名称与系统托盘实时切换 |
| **[@whuib](https://github.com/whuib)** | [PR #250](https://github.com/jackotom/hongguo-drama/pull/250) — 弹幕与评论优先展示红果官方 PNG 表情及无抖动 Emoji 回退 |
| **[@ekkooo233](https://github.com/ekkooo233)** | [PR #244](https://github.com/jackotom/hongguo-drama/pull/244) — 红果在线剧集观看进度云端同步 |
| **[@yueguang2](https://github.com/yueguang2)** | [PR #234](https://github.com/jackotom/hongguo-drama/pull/234) — 修复新版官方收藏夹读取、JSON POST 签名与 19 位剧号精度 |
| **[@GreenLv](https://github.com/GreenLv)** · **[@SunMoonStar2000](https://github.com/SunMoonStar2000)** | [PR #226](https://github.com/jackotom/hongguo-drama/pull/226)（macOS 兼容回退与 Anime4K 释放）、[Issue #223](https://github.com/jackotom/hongguo-drama/issues/223)（Linux Wayland 小窗修复） |
| **[@xiaowangbb](https://github.com/xiaowangbb)** · **[@hoangnecon](https://github.com/hoangnecon)** | [PR #194](https://github.com/jackotom/hongguo-drama/pull/194)（官方收藏夹云端书架）、[PR #189](https://github.com/jackotom/hongguo-drama/pull/189) / [#190](https://github.com/jackotom/hongguo-drama/pull/190)（SDK 会话复用与批量取源） |
| **[@boomanjing](https://github.com/boomanjing)** · **[@eric783219](https://github.com/eric783219)** | [Issue #300](https://github.com/jackotom/hongguo-drama/issues/300)（推动「新剧」分类与新剧榜）、[Issue #292](https://github.com/jackotom/hongguo-drama/issues/292)（推动 Windows 目录便携版与自更新） |

### 上游项目与开源许可

本项目延续上游的 **[GPL-3.0](LICENSE)** 许可，并保留修改与来源声明；隐私政策见 [PRIVACY.md](PRIVACY.md)，详细变更见 [NOTICE](NOTICE)，第三方组件许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。感谢以下项目提供的宝贵基础与参考：

- **[327044572/hongguo-downloader](https://github.com/327044572/hongguo-downloader)**：原始上游项目。
- **[zhenyong97/hongguo-downloader](https://github.com/zhenyong97/hongguo-downloader)**：Mac 移植的直接基础。
- **[N3urda/hongguoTV](https://github.com/N3urda/hongguoTV)** 与 **[woshishiq1/drpys](https://github.com/woshishiq1/drpys)**（含 **ermilylu** 的 Android v5 签名公开提交）：App 片源算法来源与参考，详见 [算法来源声明](src/native/licenses/NOTICE.txt)。
- **[beilunyang/openhongguo](https://github.com/beilunyang/openhongguo)**：社区 SDK 取源参考。
- **[Hululu007/drpy-node](https://github.com/Hululu007/drpy-node/tree/295f2b7047e14122d542a7736cb931e81abcf85c)**：西饭接口路径与返回结构参考；适配器独立编写。
- **Electron、React、FFmpeg 与 x264**：桌面运行、界面与媒体处理核心组件。
