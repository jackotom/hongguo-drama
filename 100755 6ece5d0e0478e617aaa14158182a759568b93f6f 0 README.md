<p align="center">
  <img src="build/icon.png" alt="Hongguo Drama Desktop Icon" width="112" height="112">
</p>

<h1 align="center">Hongguo Drama · Desktop</h1>

<p align="center"><strong>Discover, stream, sync, download, and merge short dramas in one desktop app.</strong></p>

<p align="center">
  Unified browsing across Hongguo, Xifan, Hema, and custom sources on macOS, Windows, and Linux.<br>
  Immersive binge mode, multi-threaded downloads, optional Hongguo account sync, and local SQLite storage.
</p>

<p align="center">
  <a href="https://jaoktom.cv/"><img alt="Official Download Page (jaoktom.cv)" src="docs/assets/btn-download-site-en.svg" height="54"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="GitHub Release Assets" src="docs/assets/btn-download-github-en.svg" height="54"></a>
</p>

<p align="center">
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/jackotom/hongguo-drama?style=flat-square"></a>
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-555555?style=flat-square">
  <img alt="macOS arm64 / x64 · Windows x64 · Linux x64" src="https://img.shields.io/badge/platforms-Mac_arm64_%2F_x64_%C2%B7_Windows_x64_%C2%B7_Linux_x64-55746b?style=flat-square">
  <img alt="Local SQLite + Optional Cloud Sync" src="https://img.shields.io/badge/storage-local_SQLite_%2B_optional_sync-2f6f62?style=flat-square">
  <a href="LICENSE"><img alt="GPL-3.0 License" src="https://img.shields.io/badge/license-GPL--3.0-555555?style=flat-square"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README_ZH.md">简体中文</a>
</p>

<p align="center">
  <a href="#download--install"><strong>Download</strong></a> ·
  <a href="#core-features">Core Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#preview">Preview</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="https://github.com/jackotom/hongguo-drama/issues">Issues</a>
</p>

## Download & Install

<p align="center">
  <a href="https://jaoktom.cv/"><img alt="Official Download Page (jaoktom.cv)" src="docs/assets/btn-download-site-en.svg" height="54"></a>
  &nbsp;&nbsp;
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="GitHub Release Assets" src="docs/assets/btn-download-github-en.svg" height="54"></a>
</p>

> [!IMPORTANT]
> ### ⬇️ Where to Download
> - **Recommended — Official Download Page:** **[https://jaoktom.cv/](https://jaoktom.cv/)** *(Fast CDN mirror + direct links for all 4 platforms)*
> - **Backup — GitHub Release Assets:** **[Open Latest Release Assets](https://github.com/jackotom/hongguo-drama/releases/latest)** · [All Releases & Changelogs](https://github.com/jackotom/hongguo-drama/releases) *(Includes `SHA256SUMS.txt`)*

All four-platform packages are built automatically via GitHub Actions (unsigned / unnotarized). Click a link below for your platform:

| Platform | Download Entry | Package Types & Notes |
|---|---|---|
| **Apple Silicon Mac** (M1–M4, macOS 13+) | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-arm64`), unsigned; see First Launch below |
| **Intel Mac** (x64, macOS 13+) | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `DMG` / `ZIP` (`mac-x64`), unsigned; see First Launch below |
| **Windows x64** | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `Installer` / `Portable EXE` / `Portable ZIP`, unsigned EXE |
| **Linux x64** | **[Official Site](https://jaoktom.cv/)** · [GitHub Assets](https://github.com/jackotom/hongguo-drama/releases/latest) | `AppImage`, mark executable before running |

> **Android Phone APK / Android TV:** Please download from [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) (independently maintained).

### First Launch Tips

> [!WARNING]
> **macOS (unsigned / unnotarized builds)**
>
> macOS may report that the app is "damaged" or from an "unidentified developer" on first launch:
> 1. Open the `.dmg` and drag the app into **Applications**.
> 2. Run in Terminal:
>    ```sh
>    xattr -cr /Applications/红果短剧.app
>    ```
> 3. Open the app from Applications. If prompted again, allow it in **System Settings → Privacy & Security**.

| Platform | First Launch |
|---|---|
| **Windows** | If Microsoft Defender SmartScreen warns on the unsigned EXE, click **More info → Run anyway**. |
| **Linux** | Make the AppImage executable and run it: `chmod +x hongguo-downloader-*-linux-x64.AppImage && ./hongguo-downloader-*-linux-x64.AppImage` |

## Core Features

| Capability | What You Get |
|---|---|
| **Unified Discovery & Custom Sources** | Search Hongguo, Xifan, and Hema in one place; browse categories, charts, search suggestions, share-link parsing, sequel/prequel lookup, and batch-import custom sources (including Apple CMS V10 XML & HLS). |
| **Smooth Playback & Immersive Mode** | Multi-node edge racing, local chunked LRU stream cache, 2-episode prefetch & background H.264 pre-transcoding, WebCodecs + WASM HEVC dual soft-decode fallback, 0.25x–4x speed, per-drama skip intro/outro, official PNG danmaku emojis, lights-off mode, and 5 vertical fit modes (including ambient blur fill). |
| **Account & Cloud Sync** | Optional Hongguo SMS login with cloud watch progress sync, official bookmark folders, likes/reservations/messages, cloud history management, and posting comments/danmaku. |
| **Multi-Threaded Download & Merge** | Chunked Range concurrent downloads with CDN failover, quality selection, codec unification option, offline danmaku/comment sidecars, broken-link recovery, and smart fast / H.264-compatible full-series MP4 merging. |
| **Flexible Windows & Diagnostics** | Landscape/portrait layouts, always-on-top, window opacity & click-through, stealth mini-window, system Picture-in-Picture, tray minimize, PNG screenshots, and one-click Playback Diagnostics. |
| **Multi-Language & In-App Updates** | Auto-follows system locale (Simplified Chinese, Traditional Chinese, English) with manual switching in Settings, plus built-in update checks with mirror and GitHub Release downloads. |

## Disclaimer

This project is an unofficial desktop client independently maintained by an individual developer for learning, research, and personal technical exchange. It is not affiliated with, sponsored by, endorsed by, or officially authorized by Hongguo Drama or its operators. Third-party names and trademarks are referenced solely to describe compatibility.

- **Third-Party APIs & Content**: Content is fetched from third-party interfaces controlled by their respective platforms. All copyrights to videos, images, and text belong to their respective owners. This project's open-source license applies only to its source code and grants no rights to third-party content, services, or accounts.
- **Usage Boundaries**: Users must comply with applicable laws, platform terms of service, and rights holders' requirements. Do not use this app to bypass paywalls, access controls, or DRM, or for unauthorized redistribution or commercial use.
- **Service & Account Risks**: Third-party endpoints may change, rate-limit, or stop working at any time. Availability and continuous maintenance are not guaranteed.
- **Limitation of Liability**: Provided "as is" without warranty of any kind, to the extent permitted by applicable law.
- **Rights Holder Feedback**: If you are a rights holder and believe this project infringes your rights, please open an [Issue](https://github.com/jackotom/hongguo-drama/issues) with details and proof of ownership. Do not post credentials or sensitive personal data publicly.

## Quick Start

1. Open **Settings** and choose your download folder.
2. Browse in **Discover**, or search by title, share link, or drama ID.
3. Open a drama's details to stream immediately or queue episodes for download.
4. Resume anytime from **My Library** or **Watch History**; manage retries and full-series MP4 merging in **Downloads**.

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `Space` | Play / Pause |
| `←` / `→` | Seek backward / forward 5 seconds |
| `↑` / `↓` | Previous / Next episode |
| `A` | Toggle auto-play next |
| `S` / `D` | Decrease / Increase playback speed (default step 0.25x) |
| `F` | Toggle fullscreen |
| `Esc` | Exit portrait fill-window mode or close menus/dialogs |

All shortcuts can be customized in **Settings → Playback Shortcuts**.

## Preview

![Hongguo Drama 9.9.1 discover view](docs/screenshots/macos-v9.9.1-discover.png)

## FAQ

- **Why are some episodes locked or unavailable?** Availability and resolution are determined by the upstream sources. The app does not bypass paywalls or unlock paid episodes.
- **Where are settings, history, and downloads stored?**
  - macOS: `~/Library/Application Support/hongguo-downloader/`
  - Windows Installer: `%APPDATA%\hongguo-downloader\`
  - Windows Portable: `data\` alongside the executable
  - Linux: `~/.config/hongguo-downloader/`
- **How do I switch interface language?** The app defaults to Chinese on Chinese system locales (`zh*`) and English on all other locales (reading `LC_ALL` / `LC_MESSAGES` / `LANG` on Linux). You can override this anytime in **Settings → Language**.
- **How do I report a bug?** Open an [Issue](https://github.com/jackotom/hongguo-drama/issues) with your app version, OS/architecture, source, reproduction steps, and error message (strip any personal paths or proxy credentials).

## Building from Source

Built with **Electron + React + Node.js** (requires Node.js 22.12+).

```sh
git clone https://github.com/jackotom/hongguo-drama.git
cd hongguo-drama
npm ci
npm run dev
```

For platform packaging, FFmpeg/x264 GPLv3 corresponding source packages, and release workflows, see [docs/RELEASING.md](docs/RELEASING.md) and the full Chinese documentation in [README_ZH.md](README_ZH.md).

## License & Acknowledgments

Licensed under **[GPL-3.0](LICENSE)**. See [NOTICE](NOTICE), [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), and [CONTRIBUTORS.md](CONTRIBUTORS.md) for upstream attributions and contributor credits.
