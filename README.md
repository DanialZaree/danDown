<p align="center">
  <img src="./public/logo.png" alt="danDown Logo" width="112" />
</p>

<h1 align="center">danDown</h1>

<p align="center">
  <b>A fast, open-source, crash-resistant desktop download manager and media grabber built with Rust, Tauri, Next.js, and bundled aria2c & yt-dlp.</b>
</p>

<p align="center">
  <a href="https://dandown.tech">Website</a> ·
  <a href="https://github.com/DanialZaree/danDown/releases">Releases</a> ·
  <a href="https://dandown.tech/docs">Docs</a> ·
  <a href="https://dandown.tech/changelog">Changelog</a>
</p>

<p align="center">
  <a href="https://github.com/DanialZaree/danDown/releases">
    <img src="https://img.shields.io/github/v/release/DanialZaree/danDown" alt="Release" />
  </a>
  <a href="https://github.com/DanialZaree/danDown/stargazers">
    <img src="https://img.shields.io/github/stars/DanialZaree/danDown" alt="Stars" />
  </a>
  <a href="https://github.com/DanialZaree/danDown/issues">
    <img src="https://img.shields.io/github/issues/DanialZaree/danDown" alt="Issues" />
  </a>
  <a href="LICENSE-MIT">
    <img src="https://img.shields.io/github/license/DanialZaree/danDown" alt="License" />
  </a>
</p>

<p align="center">
  <img src="./docs/store-assets/screenshot-1-1280x800.png" alt="danDown Desktop App & Browser Extension" width="840" />
</p>

---

## Features

- **Dual-Engine Downloads** — multi-threaded chunked Rust engine alongside bundled `aria2c` supporting HTTP/HTTPS, FTP/SFTP, Magnet links, and `.torrent` files.
- **Video & Audio Downloads (1,000+ Sites)** — powered by bundled `yt-dlp` and `ffmpeg` with a 2-column quality picker for YouTube, SoundCloud, Bandcamp, Mixcloud, Audiomack, and more, including M4A and 320 kbps MP3 audio extraction.
- **Smart Auto-Categorization** — automatically organizes files into `danDown/video`, `danDown/img`, `danDown/audio`, `danDown/archives`, `danDown/programs`, `danDown/documents`, and `danDown/other`.
- **Browser Extensions (Chrome & Firefox)** — automatic download interception, interactive capture dialog, multi-link selection pill, floating video/audio stream button, and redirected/signed CDN filename detection over a localhost bridge (`127.0.0.1:17890`) restricted to extension and app origins.
- **Named Queues & Batch Import** — organize downloads into custom queues and paste raw text, Markdown, or copied rich HTML links to extract, filter, and batch-queue URLs.
- **Live Telemetry, Themes & Crash-Safe State** — real-time Internet & Disk I/O chart, SQLite-backed resumable state, automatic retry with exponential backoff, proxy/auth/custom header/cookie support, speed limits, scheduled downloads, and full Light & Dark mode.
- **Zero Telemetry & Native Integration** — runs locally with no tracking, minimizes cleanly to the system tray, supports optional auto-startup, and includes an in-app updater.

---

## Installation

### macOS (Homebrew — Recommended)

```bash
brew install --cask danialzaree/tap/dandown
```

The Homebrew cask automatically handles Gatekeeper quarantine removal and ad-hoc signing during installation.

### Windows, macOS & Linux Installers

Download the latest release from **[dandown.tech](https://dandown.tech)** or the **[GitHub Releases](https://github.com/DanialZaree/danDown/releases)** page:

- **Windows** — `.exe` (NSIS installer) or `.msi`
- **macOS** — `_aarch64.dmg` (Apple Silicon) or `_x64.dmg` (Intel)
- **Linux** — `.AppImage`, `.deb`, or `.rpm`

#### Manual macOS DMG Gatekeeper Note (Unsigned App)

If you install manually from a `.dmg` instead of Homebrew, macOS may block the unsigned app. After dragging `danDown (Beta).app` to `/Applications`, run:

```bash
xattr -r -d com.apple.quarantine /Applications/danDown\ \(Beta\).app
```

#### Windows SmartScreen Note

Windows may show a **SmartScreen** prompt for unsigned installers. Click **More info** and then **Run anyway**.

---

## Browser Extensions

- **Chrome / Edge / Brave / Opera**: Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab).
- **Firefox**: Install from [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/dandown/).

For local development, you can also load `browser-extension/` unpacked via `chrome://extensions` (or use **Open Extension Folder** in **danDown → Settings**).

---

## Build from Source

### Prerequisites

- **Rust (stable)** & `cargo`
- **Node.js 18+** and **pnpm**
- **Tauri v2 prerequisites**:
  - **Windows**: Visual Studio Build Tools (MSVC) + WebView2 Runtime
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`)
  - **Linux**: GTK/WebKitGTK and bundling deps (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`)

### Clone & Install

```bash
git clone https://github.com/DanialZaree/danDown.git
cd danDown
pnpm install
```

### Development

```bash
pnpm tauri dev
# or
pnpm dev:all
```

### Release Build

```bash
pnpm tauri build
```

Built installers and packages are output under `src-tauri/target/release/bundle/`.

---

## Architecture

- **Rust + Tokio** — async chunked HTTP downloader, origin-validated local browser bridge (`127.0.0.1:17890`), tray lifecycle, and sidecar controllers for `aria2c`, `yt-dlp`, and `ffmpeg`.
- **Tauri v2** — lightweight native desktop shell, OS integration, and capability security.
- **Next.js + Tailwind CSS + shadcn/ui** — desktop UI with Light & Dark themes, live SVG speed/disk telemetry, and queue management.
- **SQLite (`sqlx`)** — persistent state and chunk tracking across restarts.

---

## License

Dual-licensed under **[MIT](LICENSE-MIT)** or **[Apache-2.0](LICENSE-APACHE)**.
