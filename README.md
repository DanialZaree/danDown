<!-- prettier-ignore -->
<div align="center">

<img src="./public/logo.png" alt="danDown logo" align="center" height="84" />

# danDown

[![Latest Release](https://img.shields.io/github/v/release/DanialZaree/danDown?style=flat-square&label=Release&color=111113)](https://github.com/DanialZaree/danDown/releases/latest)
[![Platforms](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-2563eb?style=flat-square)](https://dandown.tech)
[![Chrome Web Store](https://img.shields.io/badge/Chrome-Extension-16a34a?style=flat-square&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab)
[![Firefox Add-ons](https://img.shields.io/badge/Firefox-Add--on-ff7139?style=flat-square&logo=firefox&logoColor=white)](https://addons.mozilla.org/en-US/firefox/addon/dandown/)
<br />
[![Rust](https://img.shields.io/badge/Rust-Tokio-000000?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24c8db?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app)
[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![License](https://img.shields.io/github/license/DanialZaree/danDown?style=flat-square&color=64748b)](LICENSE-MIT)

If you like **danDown**, consider starring the repository — it helps others discover the project.

[Overview](#overview) • [Features](#features) • [Installation](#installation) • [Browser Extensions](#browser-extensions) • [Architecture](#architecture) • [Build from Source](#build-from-source) • [Website](https://dandown.tech)

<br />

<img src="./docs/store-assets/screenshot-1-1280x800.png" alt="danDown desktop app and browser extension preview" width="880" />

</div>

## Overview

**danDown** is a fast, open-source, crash-resistant desktop download manager and media grabber for **Windows, macOS, and Linux**. It combines a multi-threaded chunked Rust downloader with bundled `aria2c`, `yt-dlp`, and `ffmpeg` sidecars inside a lightweight [Tauri v2](https://v2.tauri.app) shell — paired with official Chrome and Firefox extensions over a hardened localhost bridge.

> [!TIP]
> On macOS, install danDown in a single command via Homebrew:
> `brew install --cask danialzaree/tap/dandown`

## Features

| Feature                                     | Details                                                                                                                                                                                                                 |
| :------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dual-Engine Downloads**                   | Multi-threaded chunked Rust HTTP/HTTPS engine alongside bundled `aria2c` for BitTorrent (`.torrent`), Magnet links, FTP, and SFTP.                                                                                      |
| **Video & Audio Extraction (1,000+ Sites)** | Bundled `yt-dlp` and `ffmpeg` with a 2-column quality picker for YouTube, SoundCloud, Bandcamp, Mixcloud, Audiomack, and more — including M4A and 320 kbps MP3 audio extraction.                                        |
| **Official Browser Extensions**             | Seamless interception for Chrome, Edge, Brave, Opera, and Firefox with an interactive capture dialog, multi-link selection pill, floating media button, and signed CDN filename detection.                              |
| **Smart Auto-Categorization**               | Automatically organizes completed files into structured folders under `danDown/` (`video`, `audio`, `img`, `archives`, `programs`, `documents`, `other`).                                                               |
| **Crash-Safe Persistence**                  | SQLite-backed chunk tracking survives restarts and crashes, with exponential backoff retries, named queues, batch link extraction from raw text/HTML/Markdown, speed limits, scheduling, proxies, headers, and cookies. |
| **Native Desktop Experience**               | Light and Dark themes, live Internet & Disk I/O telemetry charts, system tray background mode, optional auto-startup, and an in-app updater.                                                                            |
| **Privacy-First by Design**                 | Zero telemetry or analytics. All queues, history, and settings remain strictly local.                                                                                                                                   |

## Installation

### macOS (Homebrew — Recommended)

```bash
brew install --cask danialzaree/tap/dandown
```

The Homebrew cask automatically clears Gatekeeper quarantine attributes and applies ad-hoc signing during installation.

### Windows, macOS & Linux Installers

Download the latest release from **[dandown.tech](https://dandown.tech)** or **[GitHub Releases](https://github.com/DanialZaree/danDown/releases/latest)**:

| Platform    | Architecture            | Package                       |
| :---------- | :---------------------- | :---------------------------- |
| **Windows** | x64                     | `.exe` (NSIS) · `.msi`        |
| **macOS**   | Apple Silicon (`arm64`) | `_aarch64.dmg`                |
| **macOS**   | Intel (`x64`)           | `_x64.dmg`                    |
| **Linux**   | x64                     | `.AppImage` · `.deb` · `.rpm` |

> [!NOTE]
> **Unsigned binary prompts:**
>
> - **macOS (manual `.dmg` only):** After dragging `danDown (Beta).app` into `/Applications`, run `xattr -r -d com.apple.quarantine /Applications/danDown\ \(Beta\).app`.
> - **Windows:** If SmartScreen appears, choose **More info** → **Run anyway**.

## Browser Extensions

Pair the desktop app with the companion extension for automatic download capture and media detection:

| Browser                             | Install                                                                                                                |
| :---------------------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| **Chrome, Edge, Brave, Opera, Arc** | [Chrome Web Store](https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab) |
| **Firefox, Zen, LibreWolf**         | [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/dandown/)                                             |

To test local extension changes, load `browser-extension/` unpacked in `chrome://extensions` or open it directly via **Settings → Open Extension Folder** inside danDown.

## Smart Folder Layout

By default, danDown routes every download into a clean category directory inside your downloads folder:

```text
danDown/
├── video/       # MP4, MKV, WebM, MOV, AVI, streams
├── audio/       # MP3, M4A, FLAC, WAV, OGG, OPUS
├── img/         # PNG, JPG, WebP, SVG, GIF, PSD
├── archives/    # ZIP, RAR, 7Z, TAR, GZ, ISO
├── programs/    # EXE, MSI, DMG, PKG, DEB, RPM, AppImage
├── documents/   # PDF, DOCX, XLSX, PPTX, EPUB, TXT
└── other/       # Everything else
```

## Architecture

```mermaid
flowchart LR
  Ext["Browser Extension<br/>(Chrome / Firefox)"] -->|"Origin-validated HTTP<br/>127.0.0.1:17890"| Bridge["Rust Local Bridge"]
  UI["Next.js + Tailwind UI<br/>(Tauri WebView)"] <-->|"Tauri IPC"| Core["Rust + Tokio Core"]
  Bridge --> Core
  Core --> HTTP["Chunked HTTP Engine"]
  Core --> Aria["aria2c Sidecar<br/>(Torrent / Magnet / FTP)"]
  Core --> Ytdlp["yt-dlp + ffmpeg<br/>(Video & Audio)"]
  Core --> DB[("SQLite (sqlx)")]
```

| Directory              | Description                                                                                                                                                                          |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src-tauri/`           | Rust backend, chunked HTTP engine, SQLite persistence, origin-validated localhost bridge (`127.0.0.1:17890`), tray lifecycle, and sidecar controllers (`aria2c`, `yt-dlp`, `ffmpeg`) |
| `app/` & `components/` | Next.js 15 + Tailwind CSS + shadcn/ui desktop interface, Light/Dark themes, live speed/disk telemetry, and queue management                                                          |
| `browser-extension/`   | Chrome MV3 and Firefox WebExtension source (`manifest.json` & `manifest.firefox.json`)                                                                                               |
| `scripts/`             | Build, sidecar preparation, version bumping, and extension packaging utilities                                                                                                       |

> [!IMPORTANT]
> **Local Bridge Security:** The desktop bridge binds strictly to `127.0.0.1:17890`, validates incoming `Origin` headers against extension and Tauri origins, and rejects external web origins with `403 Forbidden`. All release artifacts are built in GitHub Actions with published `SHA256SUMS.txt` checksums and build provenance attestations.

## Build from Source

<details>
<summary><strong>Prerequisites (Rust, Node.js, pnpm, Tauri v2)</strong></summary>

<br />

- **Rust (stable)** & `cargo`
- **Node.js 18+** & **pnpm**
- **Tauri v2 OS dependencies**:
  - **Windows:** Visual Studio Build Tools (MSVC) + WebView2 Runtime
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux:** `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`

</details>

```bash
# 1. Clone and install dependencies
git clone https://github.com/DanialZaree/danDown.git
cd danDown
pnpm install

# 2. Start the desktop app in development mode
pnpm tauri dev

# 3. Run Rust unit tests
pnpm test

# 4. Build production installers (output: src-tauri/target/release/bundle/)
pnpm tauri build

# 5. Package Chrome & Firefox extensions (output: dist/)
pnpm package:extension
```
