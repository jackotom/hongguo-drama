<p align="center">
  <img src="build/icon.png" alt="Hongguo Drama Desktop Icon" width="104" height="104">
</p>

<h1 align="center">Hongguo Drama · Desktop</h1>

<p align="center">
  <strong>Discover, binge, self-heal playback with AI, sync, download, and merge short dramas in one native-feeling desktop app.</strong>
</p>

<p align="center">
  Unified discovery across Hongguo, Xifan, Hema, optional overseas sources, and custom feeds on <strong>macOS</strong>, <strong>Windows</strong>, and <strong>Linux</strong>.<br>
  Powered by local SQLite storage, optional Hongguo cloud sync, signed dynamic source policies, and one-click AI playback repair.
</p>

<p align="center">
  <a href="https://jaoktom.cv/"><img alt="Official Download Page (jaoktom.cv)" src="docs/assets/btn-download-site-en.svg" height="54"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="GitHub Release Assets" src="docs/assets/btn-download-github-en.svg" height="54"></a>
</p>

<p align="center">
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/jackotom/hongguo-drama?style=flat-square&color=c8383d"></a>
  <img alt="Platforms: macOS arm64 / x64, Windows x64, Linux x64" src="https://img.shields.io/badge/platforms-macOS_arm64_%2F_x64_%C2%B7_Win_x64_%C2%B7_Linux_x64-4b5563?style=flat-square">
  <img alt="AI Self-Check & Local Agent Bridge" src="https://img.shields.io/badge/diagnostics-AI_Self--Check_%26_Policy_Hub-2f6f62?style=flat-square">
  <img alt="Local SQLite + Optional Cloud Sync" src="https://img.shields.io/badge/storage-SQLite_%2B_Optional_Cloud_Sync-55746b?style=flat-square">
  <a href="LICENSE"><img alt="GPL-3.0 License" src="https://img.shields.io/badge/license-GPL--3.0-555555?style=flat-square"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README_ZH.md">简体中文</a> · <a href="README_VI.md">Tiếng Việt</a>
</p>

<p align="center">
  <a href="#download--install"><strong>Download</strong></a> ·
  <a href="#whats-new-in-10x">What's New</a> ·
  <a href="#interface-gallery">Gallery</a> ·
  <a href="#quick-start--shortcuts">Shortcuts</a> ·
  <a href="#nas--docker-web-mode">NAS / Docker</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="#building-from-source">Build</a> ·
  <a href="PRIVACY.md">Privacy</a> ·
  <a href="https://github.com/jackotom/hongguo-drama/issues">Issues</a>
</p>

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-discover.webp" alt="Hongguo Drama v10.4.1 Discover View" width="100%">
</p>
<p align="center">
  <sub><strong>v10.4.1 on macOS</strong> — Clean warm-light library interface with New Releases, 5 official charts, and instant playback.</sub>
</p>

---

## Download & Install

> [!IMPORTANT]
> ### Where to Download
> - **Recommended — Official Download Page:** **[https://jaoktom.cv/](https://jaoktom.cv/)** *(Fast Cloudflare R2 mirror + step-by-step guide for all 4 platforms)*
> - **Backup — GitHub Release Assets:** **[Open Latest Release](https://github.com/jackotom/hongguo-drama/releases/latest)** · [All Releases & Changelogs](https://github.com/jackotom/hongguo-drama/releases) *(Includes `SHA256SUMS.txt`)*

All four-platform binaries are built cleanly via GitHub Actions (unsigned / unnotarized):

| Platform | Download Entry | Package Types & Notes |
|---|---|---|
| **Apple Silicon Mac** (M1–M4, macOS 13+) | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-arm64`), unsigned; supports in-app self-replace updates |
| **Intel Mac** (x64, macOS 13+) | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-x64`), unsigned; supports in-app self-replace updates |
| **Windows x64** | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `NSIS Installer` / `Single-file Portable EXE` / `Extract-and-run Portable ZIP` (with in-app auto-update), unsigned |
| **Linux x64** | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `AppImage`, built-in WASM soft-decode fallback & FFmpeg runtime probe |

> **Android Phone APK / Android TV:** Please download from [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) (independently maintained; not part of this repository's 4-platform release assets or verification).

### First Launch Tips

> [!WARNING]
> **macOS (unsigned / unnotarized builds)**
>
> macOS may warn that the app is "damaged" or from an "unidentified developer" on first launch:
> 1. Open the `.dmg` and drag **红果短剧.app** into **Applications**.
> 2. Run in Terminal:
>    ```sh
>    xattr -cr /Applications/红果短剧.app
>    ```
> 3. Open the app from Applications. If prompted again, allow it in **System Settings → Privacy & Security**.

| Platform | First Launch |
|---|---|
| **Windows** | If Microsoft Defender SmartScreen warns on the unsigned EXE, click **More info → Run anyway**. |
| **Linux** | Make the AppImage executable and run: `chmod +x hongguo-downloader-*-linux-x64.AppImage && ./hongguo-downloader-*-linux-x64.AppImage` |

---

## What's New in 10.x

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>AI Self-Check &amp; Local Agent Bridge</h3>
      <ul>
        <li><strong>Multi-turn upstream probing:</strong> One-click AI diagnosis in <em>Playback Diagnostics</em> inspects failing routes, rotates device fingerprints, verifies real streams in a sandbox, and displays live turn-by-turn traces.</li>
        <li><strong>Bring your own engine:</strong> Auto-detects local CLI agents (<code>Codex</code>, <code>Claude Code</code>, <code>Antigravity CLI</code>, <code>Gemini CLI</code>, <code>OpenCode</code>), local runtimes (<code>Ollama</code>, <code>LM Studio</code>), and 10+ OpenAI-compatible APIs (DeepSeek, SiliconFlow, DashScope, Volcengine, Moonshot, Zhipu, OpenRouter, Gemini, OpenAI, Custom).</li>
        <li><strong>Safe by design:</strong> Controlled <code>127.0.0.1</code> bridge with one-time tokens &amp; anti-DNS-rebinding, automatic secret/path redaction, OS-encrypted API keys, and one-click restore to official policies.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Dynamic Policies &amp; Community Hub</h3>
      <ul>
        <li><strong>Signed hot-updates:</strong> Ed25519-verified source policy packs update endpoints and request parameters without executing remote scripts.</li>
        <li><strong>Custom v2 routing:</strong> Define public HTTPS routes with declarative <code>extract</code> rules and strict anti-SSRF / private-IP guards.</li>
        <li><strong>Share &amp; import anywhere:</strong> Copy sanitized diagnostic prompts for external AIs, import via <code>hongguo-drama://</code> deep links or JSON files, deduplicate by fingerprint, and share via the Community Strategy Hub.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Flagship Playback &amp; Immersive Feed</h3>
      <ul>
        <li><strong>Multi-Episode Merge Playback:</strong> Combine every <em>N</em> short episodes into one seamless continuous stream with smooth audio transitions—no stutter or pops across 100+ episode series.</li>
        <li><strong>Native-stream priority &amp; watchdog:</strong> Automatic fallback from ByteVC2 to native HEVC/H.264 streams, 45 s stall watchdog, multi-node edge racing, local chunked LRU stream cache, 2-episode prefetch + background H.264 pre-transcoding, and WebCodecs + WASM HEVC dual soft-decode.</li>
        <li><strong>Immersive controls:</strong> 5 vertical fit modes (including real-time ambient blur fill), lock-to-series toggle, official PNG danmaku emojis, hold-Space clean 2x speed, per-drama skip intro/outro, lights-off mode, and Anime4K 2x enhancement.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Unified Discovery &amp; Multi-Source Catalog</h3>
      <ul>
        <li><strong>Domestic sources built in:</strong> Search and browse <strong>Hongguo</strong> (with the new <strong>New Releases</strong> category &amp; 5 official charts: Overall, New, Live-Action, Comic, AI + Shake-to-Discover), <strong>Xifan</strong>, and <strong>Hema</strong> together.</li>
        <li><strong>Optional overseas sources (Desktop):</strong> Enable <strong>DramaBox</strong> or <strong>ReelShort</strong> with isolated local web login (strictly for viewing your own legitimately unlocked content; proxy-aware).</li>
        <li><strong>Custom feeds &amp; tools:</strong> Batch import/export custom sources (local files, URLs, pasted lists) with Apple CMS V10 XML, HLS streaming, share-link/ID parsing, and prequel/sequel lookup.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Multi-Threaded Downloads &amp; GPU Merging</h3>
      <ul>
        <li><strong>Fast &amp; resilient queue:</strong> Chunked Range concurrent downloads with CDN failover, resolution filter view, quality selection, and optional per-series codec unification.</li>
        <li><strong>Hardware-accelerated transcode &amp; merge:</strong> Optional GPU encoding via macOS VideoToolbox, Windows NVIDIA NVENC / AMD AMF, and Linux NVENC for smart fast merge or H.264-compatible full-series MP4 export (with missing-episode alerts).</li>
        <li><strong>Offline extras &amp; recovery:</strong> Export danmaku/comment sidecars, merge danmaku alongside full-series video, and scan folders to relink moved/renamed downloads.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>Cloud Sync, Flexible Windows &amp; NAS Web</h3>
      <ul>
        <li><strong>Optional Hongguo account sync:</strong> SMS login with cloud watch-progress sync, cloud history management, official bookmark folders (create/rename/move/delete), likes, reservations, messages, and posting comments/danmaku.</li>
        <li><strong>Desktop ergonomics:</strong> Landscape/portrait layouts, always-on-top, window opacity &amp; click-through, stealth mini-window, system Picture-in-Picture, tray minimize, sleep prevention, PNG snapshots, and Simplified/Traditional Chinese &amp; English UI.</li>
        <li><strong>Self-hosted NAS Web/API:</strong> Included in source (<code>server/</code> &amp; <code>compose.yaml</code>) with dual-mode Username/Password (7-day HttpOnly cookie) and <code>HONGGUO_TOKEN</code> authentication.</li>
      </ul>
    </td>
  </tr>
</table>

---

## Interface Gallery

<p align="center">
  <img src="docs/screenshots/macos-v10.4.1-immersive.webp" alt="Hongguo Drama v10.4.1 Immersive Feed" width="100%">
</p>
<p align="center">
  <sub><strong>Immersive Binge Feed</strong> — Full-bleed vertical playback, official PNG danmaku emojis, 1080P stream indicator, lock-to-series toggle, 5 fit modes, and lights-off controls.</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-diagnostics.webp" alt="Playback Diagnostics and AI Self-Check" width="100%"><br>
      <sub><strong>Playback Diagnostics &amp; AI Self-Check</strong><br>One-click AI repair, WebCodecs/WASM soft-decode selector, loopback proxy &amp; firewall tools, device fingerprint rotation, and signed policy auto-check.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-account.webp" alt="Hongguo Account and Cloud Sync" width="100%"><br>
      <sub><strong>Hongguo Account &amp; Cloud Sync</strong><br>Unified watch history, progress sync toggle, official bookmark folders, likes, reservations, and inbox messages.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-trending.webp" alt="Trending Charts and New Releases" width="100%"><br>
      <sub><strong>Trending &amp; New Releases</strong><br>Browse Overall, New Releases, Live-Action, Comic, and AI charts with source/route switching and Shake-to-Discover.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/macos-v10.4.1-settings.webp" alt="Settings and In-App Mirror Updates" width="100%"><br>
      <sub><strong>Playback Settings &amp; In-App Updates</strong><br>2-episode prefetch, background pre-transcoding, lights-off toggle, click-through hotkeys, and direct CDN mirror / GitHub updates.</sub>
    </td>
  </tr>
</table>

---

## Quick Start & Shortcuts

1. Open **Settings** and choose your download folder.
2. Browse **Discover**, **Trending**, or **Immersive Feed** — or search by title, share link, or drama ID.
3. Stream right away (with optional **Multi-Episode Merge** for rapid continuous viewing) or queue episodes for batch download & full-series MP4 merging.
4. Hit a playback hiccup? Open **Playback Diagnostics** to run **One-Click Diagnostics** or **AI Self-Check Repair**.

| Shortcut | Action |
|---|---|
| `Space` (tap) | Play / Pause |
| `Space` (hold) | Temporary clean `2x` playback speed (hides controls while held) |
| `←` / `→` | Seek backward / forward 5 seconds |
| `↑` / `↓` | Previous / Next episode (or switch series in Immersive Feed) |
| `A` | Toggle auto-play next |
| `S` / `D` | Decrease / Increase playback speed (configurable step, default `0.25x`, range `0.25x–4x`) |
| `F` | Toggle fullscreen |
| `Esc` | Exit portrait fill-window mode or close menus/dialogs |
| `Cmd/Ctrl + Shift + T` | Global click-through toggle (customizable in Settings) |

All playback shortcuts can be customized in **Settings → Playback Shortcuts**.

---

## NAS / Docker Web Mode

> [!NOTE]
> Docker images are **not** published as Release attachments (releases strictly ship the 4 desktop platforms). You can build and self-host the included `server/` web backend directly from source via [`Dockerfile`](Dockerfile) and [`compose.yaml`](compose.yaml).

Supports dual-mode authentication (Username/Password with **7-day `HttpOnly; SameSite=Strict` session cookies**, `HONGGUO_TOKEN`, or both):

```sh
# 1. Build local image from source
docker build -t hongguo-drama:local .

# 2. Configure credentials (username/password >= 8 chars, or 32–256 char token)
export HONGGUO_USER="admin"
export HONGGUO_PASSWORD="your-strong-password"
export HONGGUO_DOWNLOADS="/path/to/your/nas/downloads"

# 3. Start (edit image tag in compose.yaml if using local build)
docker compose up -d
```

---

## FAQ

- **Playback stuck, black screen with audio, or source error?**
  Open **Playback Diagnostics** in the sidebar: run **One-Click Diagnostics**, try switching the soft-decode backend (`WebCodecs` / `WASM`), fix abnormal `127.0.0.1` loopback proxy blocks, rotate the anonymous device fingerprint, or run **AI Self-Check Repair**.
- **Why are some episodes locked or unavailable?**
  Availability and resolution are controlled by upstream platforms. The app never bypasses paywalls, DRM, or paid episode locks.
- **Where are settings, SQLite database, and history stored?**
  - **macOS:** `~/Library/Application Support/hongguo-downloader/`
  - **Windows Installer:** `%APPDATA%\hongguo-downloader\`
  - **Windows Portable:** `data\` right next to the executable (keep `data\` intact when upgrading manually; extract-and-run Portable ZIP also supports in-app auto-updates)
  - **Linux:** `~/.config/hongguo-downloader/`
- **How do I switch interface language?**
  Auto-follows system locale (`zh-CN`, `zh-TW`, `en`), and can be overridden anytime in **Settings → Language** (tray menu updates immediately).
- **How do I report a bug?**
  Open an [Issue](https://github.com/jackotom/hongguo-drama/issues) with your app version, OS/architecture, source, reproduction steps, and error text (strip any cookies, tokens, personal paths, or proxy credentials).

---

## Building from Source

Built with **Electron + React + Node.js** (requires **Node.js 22.12+**).

```sh
git clone https://github.com/jackotom/hongguo-drama.git
cd hongguo-drama
npm ci
npm run dev
```

For platform packaging, FFmpeg 9.0.2 / x264 GPLv3 corresponding source notes, and release workflows, see [docs/RELEASING.md](docs/RELEASING.md) and the full Chinese documentation in [README_ZH.md](README_ZH.md).

---

## Disclaimer

This project is an unofficial desktop client independently maintained by an individual developer for learning, research, and personal technical exchange. It is not affiliated with, sponsored by, endorsed by, or officially authorized by Hongguo Drama or any third-party platform. All third-party names and trademarks are referenced solely to describe compatibility.

- **Third-Party APIs & Content:** Content is fetched from third-party interfaces controlled by their respective platforms. All copyrights to videos, images, and text belong to their respective owners. This project's GPL-3.0 license applies only to its source code and grants no rights to third-party content, services, or accounts.
- **Usage Boundaries:** Users must comply with applicable laws, platform terms of service, and rights holders' requirements. Do not use this app to bypass paywalls, access controls, or DRM, or for unauthorized redistribution, bulk scraping with personal member accounts, or commercial use.
- **Service & Account Risks:** Third-party endpoints may change, rate-limit, or stop working at any time. Availability and continuous maintenance are not guaranteed; users assume any account risk when signing in to third-party sites.
- **Limitation of Liability:** Provided "as is" without warranty of any kind, to the extent permitted by applicable law.
- **Rights Holder Feedback:** If you are a rights holder and believe this project infringes your rights, please open an [Issue](https://github.com/jackotom/hongguo-drama/issues) with details and proof of ownership. Do not post credentials or sensitive personal data publicly.

---

## Acknowledgments & License

Licensed under **[GPL-3.0](LICENSE)**.

Recent community highlights (see **[CONTRIBUTORS.md](CONTRIBUTORS.md)** for the full record):
- **[@Wong-Harry](https://github.com/Wong-Harry)** (PR #299 — NAS Web/API username & password + 7-day HttpOnly cookie login)
- **[@xixu-me](https://github.com/xixu-me)** (PR #293 — macOS `CFBundleVersion` alignment for Homebrew Cask)
- **[@Tsing-duan](https://github.com/Tsing-duan)** (PR #288, #289, #259 — Multi-Episode Merge seamless playback & disk H.264 cache reuse)
- **[@whieeeeee](https://github.com/whieeeeee)** (PR #272–#274, #276–#279 — Hold-Space clean 2x speed, player UX & HDR flicker fixes)
- **[@tenyi](https://github.com/tenyi)** (PR #225, #258 — Traditional Chinese localization & tray i18n) · **[@whuib](https://github.com/whuib)** (PR #250 — official PNG danmaku emojis) · **[@ekkooo233](https://github.com/ekkooo233)** (PR #244 — cloud watch-progress sync) · **[@yueguang2](https://github.com/yueguang2)** (PR #234) · **[@GreenLv](https://github.com/GreenLv)** (PR #226) · **[@xiaowangbb](https://github.com/xiaowangbb)** (PR #194) · **[@hoangnecon](https://github.com/hoangnecon)** (PR #189, #190)

See [PRIVACY.md](PRIVACY.md) for our Privacy Policy, and [NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for upstream projects and third-party license attributions.
