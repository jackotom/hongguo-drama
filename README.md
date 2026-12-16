<p align="center">
  <img src="build/icon.png" alt="Hongguo Drama Desktop Icon" width="112" height="112">
</p>

<h1 align="center">Hongguo Drama · Desktop</h1>

<p align="center"><strong>Discover, stream, track, download, and merge short dramas in one desktop app.</strong></p>

<p align="center">
  Unified browsing across Hongguo, Xifan, and Hema on macOS, Windows, and Linux.<br>
  Watch history, favorites, and download records are stored locally.
</p>

<p align="center">
  <a href="https://github.com/jackotom/hongguo-drama/releases/latest"><img alt="Latest Release" src="https://img.shields.io/github/v/release/jackotom/hongguo-drama?style=flat-square"></a>
  <img alt="macOS 13+" src="https://img.shields.io/badge/macOS-13%2B-555555?style=flat-square">
  <img alt="macOS arm64 / x64 · Windows x64 · Linux x64" src="https://img.shields.io/badge/platforms-Mac_arm64_%2F_x64_%C2%B7_Windows_x64_%C2%B7_Linux_x64-55746b?style=flat-square">
  <img alt="Local Storage" src="https://img.shields.io/badge/data-local_only-2f6f62?style=flat-square">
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

## Core Features

| Capability | What You Get |
|---|---|
| **Unified Discovery** | Search Hongguo, Xifan, and Hema in one place; browse categories, charts, share-link parsing, and full episode lists. |
| **Continuous Playback** | Shared progress across online and local playback with resume, auto-play next, 0.25x–4x speed, system Picture-in-Picture, and 2-episode prefetching. |
| **Download & Merge** | Episode selection, quality selection, retry failed tasks, concurrent downloads, local library management, and full-series MP4 merging. |
| **Flexible Windows** | Landscape/portrait layouts, always-on-top, stealth mini-window mode, and native Picture-in-Picture. |
| **Multi-Language UI** | Automatically follows your system locale (Chinese for `zh*` locales, English for all other locales), with manual switching in Settings (Simplified Chinese, Traditional Chinese, English). |

## Disclaimer

This project is an unofficial desktop client independently maintained by an individual developer for learning, research, and personal technical exchange. It is not affiliated with, sponsored by, endorsed by, or officially authorized by Hongguo Drama or its operators. Third-party names and trademarks are referenced solely to describe compatibility.

- **Third-Party APIs & Content**: Content is fetched from third-party interfaces controlled by their respective platforms. All copyrights to videos, images, and text belong to their respective owners. This project's open-source license applies only to its source code and grants no rights to third-party content, services, or accounts.
- **Usage Boundaries**: Users must comply with applicable laws, platform terms of service, and rights holders' requirements. Do not use this app to bypass paywalls, access controls, or DRM, or for unauthorized redistribution or commercial use.
- **Service & Account Risks**: Third-party endpoints may change, rate-limit, or stop working at any time. Availability and continuous maintenance are not guaranteed.
- **Limitation of Liability**: Provided "as is" without warranty of any kind, to the extent permitted by applicable law.
- **Rights Holder Feedback**: If you are a rights holder and believe this project infringes your rights, please open an [Issue](https://github.com/jackotom/hongguo-drama/issues) with details and proof of ownership. Do not post credentials or sensitive personal data publicly.

## Download & Install

**Current release: v9.6** (internal `9.6.0`, desktop build `9.6.1`).

Highlights in v9.6:

- **SMS phone login & expanded account interactions:** added phone + SMS login with mainland China and 14 international dial codes, mobile-app SMS code entry, upsms MFA verification, and 19-digit `user_id` precision preservation; added "My Likes", "My Reservations" (upcoming & online alerts), and "My Messages" (unread badges & categories) tabs; enabled authenticated comments, replies, timeline danmaku, likes, creator profiles/follow, and official folder create/rename/delete/19-digit move.
- **Desktop UX & viewing preferences:** added window opacity slider, mouse passthrough (modifier-key validated shortcut with Boss Key conflict guard and tray recovery), minimize-to-tray on close, prevent display sleep during playback, portrait video window fit, HD PNG frame screenshot, taste preference & blocked-tag filtering across Discover and Immersive Feed, auto next-season lookup, live search suggestions, and Hongguo share short-link generation/resolution.
- **Cross-platform reliability & i18n:** added `account-session.bin` and `source-packs.json` to Windows portable migration, and completed English & Traditional Chinese translations.
- Four-platform builds remain GitHub Actions-only (unsigned/unnotarized macOS arm64 & x64, Windows x64, Linux x64 AppImage); the Release does not actively include source archives.

| Platform | v9.6 Assets | Notes |
|---|---|---|
| **Apple Silicon Mac** (M1–M4, macOS 13+) | [DMG](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/Hongguo-9.6-mac-arm64.dmg) · [ZIP](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-mac-arm64.zip) | Cloud build (unsigned/unnotarized); see First Launch below |
| **Intel Mac** (x64, macOS 13+) | [DMG](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/Hongguo-9.6-mac-x64.dmg) · [ZIP](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-mac-x64.zip) | Cloud build (unsigned/unnotarized); see First Launch below |
| **Windows x64** | [Installer](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-win-x64-setup.exe) · [Portable EXE](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-win-x64.exe) · [Portable ZIP](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-win-x64.zip) | Cloud build; unsigned EXE |
| **Linux x64** | [AppImage](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/hongguo-downloader-9.6-linux-x64.AppImage) | Cloud build; mark executable before running |

[v9.6 Release Page](https://github.com/jackotom/hongguo-drama/releases/tag/v9.6) · [SHA256](https://github.com/jackotom/hongguo-drama/releases/download/v9.6/SHA256SUMS.txt).

> **Android Phone APK / Android TV:** Please download from [N3urda/hongguoTV](https://github.com/N3urda/hongguoTV) (independently maintained).

### First Launch Tips

> [!WARNING]
> **macOS (v9.6 is unsigned / unnotarized)**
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
| **Linux** | Make the AppImage executable and run it: `chmod +x hongguo-downloader-9.6-linux-x64.AppImage && ./hongguo-downloader-9.6-linux-x64.AppImage` |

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

![Hongguo Drama immersive feed](docs/screenshots/macos-v9.4-immersive.png)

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
