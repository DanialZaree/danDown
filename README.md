<p align="center">
  <img src="./public/logo.png" alt="danDown Logo" width="112" />
</p>

<h1 align="center">danDown</h1>

<p align="center">
  <b>A fast, crash-resistant desktop download manager and browser integration built with Rust, Tauri, Next.js, and bundled aria2c.</b>
</p>

<p align="center">
  <a href="https://github.com/DanialZaree/downdan/releases">
    <img src="https://img.shields.io/github/v/release/DanialZaree/downdan" alt="Release" />
  </a>
  <a href="https://github.com/DanialZaree/downdan/stargazers">
    <img src="https://img.shields.io/github/stars/DanialZaree/downdan" alt="Stars" />
  </a>
  <a href="https://github.com/DanialZaree/downdan/issues">
    <img src="https://img.shields.io/github/issues/DanialZaree/downdan" alt="Issues" />
  </a>
  <a href="LICENSE-MIT">
    <img src="https://img.shields.io/github/license/DanialZaree/downdan" alt="License" />
  </a>
</p>

---

## Features

- **Dual-Engine Downloads** — multi-threaded chunked Rust engine alongside bundled `aria2c` supporting HTTP/HTTPS, FTP/SFTP, Magnet links, and `.torrent` files.
- **Named Download Queues & Smart Batch Import** — organize downloads into custom queues and paste random text, Markdown, or copied rich HTML links to extract, filter, and batch-queue URLs.
- **Background Browser Extension (`browser-extension/`)** — automatic download interception, interactive capture dialog, left-click selection pill for multi-link downloads, floating video/audio stream button, and redirected/signed CDN filename detection.
- **Live Telemetry & Crash-Safe Persistence** — real-time Internet & Disk I/O chart, SQLite-backed resumable state, automatic retry with exponential backoff, proxy/auth/custom header/cookie support, speed limits, and scheduled downloads.
- **Tray Background Mode, Auto-Startup & Online Updater** — minimizes cleanly to the system tray, optionally starts with your OS, and checks GitHub Releases for new versions in-app.

---

## Installation

Download the latest release from the **[Releases](https://github.com/DanialZaree/downdan/releases)** page:

1. Open the [Releases page](https://github.com/DanialZaree/downdan/releases).
2. Download the installer or package for your OS:
   - **Windows** — `.exe` or `.msi`
   - **macOS** — `.dmg`
   - **Linux** — `.AppImage`, `.deb`, or `.rpm`
3. Install and launch **danDown**.

### macOS Gatekeeper Note (Unsigned App)

Because the app is not Apple-notarized, macOS may report that the app cannot be opened. After moving `danDown (Beta).app` to `/Applications`, run:

```bash
xattr -r -d com.apple.quarantine /Applications/danDown\ \(Beta\).app
```

### Windows SmartScreen Note

Windows may show a **SmartScreen** prompt for unsigned installers. Click **More info** and then **Run anyway**.

---

## Browser Extension Setup (Chrome / Edge / Firefox)

- **Chrome / Edge / Brave**: Install from the [Chrome Web Store](https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab).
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
git clone https://github.com/DanialZaree/downdan.git
cd downdan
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

- **Rust + Tokio** — async chunked HTTP downloader, local browser bridge (`127.0.0.1:17890`), tray lifecycle, and bundled `aria2c` sidecar controller.
- **Tauri v2** — lightweight native desktop shell, OS integration, and capability security.
- **Next.js + Tailwind CSS + shadcn/ui** — desktop UI with live SVG speed/disk telemetry and queue management.
- **SQLite (`sqlx`)** — persistent state and chunk tracking across restarts.

---

## License

Dual-licensed under **[MIT](LICENSE-MIT)** or **[Apache-2.0](LICENSE-APACHE)**.
