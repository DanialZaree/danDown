<div align="center">

<img src="./public/logo.png" alt="danDown" width="104" />

<h1>danDown</h1>

<p>
  <strong>Fast, open-source, crash-resistant desktop download manager &amp; media grabber</strong><br />
  Built with Rust, Tauri v2, Next.js, and bundled <code>aria2c</code> + <code>yt-dlp</code>.
</p>

<p>
  <a href="https://dandown.tech"><strong>Website</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/DanialZaree/danDown/releases/latest"><strong>Download</strong></a> &nbsp;·&nbsp;
  <a href="https://dandown.tech/docs"><strong>Documentation</strong></a> &nbsp;·&nbsp;
  <a href="https://dandown.tech/changelog"><strong>Changelog</strong></a> &nbsp;·&nbsp;
  <a href="https://github.com/DanialZaree/danDown/issues"><strong>Issues</strong></a>
</p>

<p>
  <a href="https://github.com/DanialZaree/danDown/releases/latest">
    <img src="https://img.shields.io/github/v/release/DanialZaree/danDown?style=flat-square&label=release&color=111113" alt="Latest Release" />
  </a>
  <a href="https://github.com/DanialZaree/danDown/releases/latest">
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2563eb?style=flat-square" alt="Platforms" />
  </a>
  <a href="https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab">
    <img src="https://img.shields.io/badge/Chrome%20Web%20Store-Extension-16a34a?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome Web Store" />
  </a>
  <a href="https://addons.mozilla.org/en-US/firefox/addon/dandown/">
    <img src="https://img.shields.io/badge/Firefox%20Add--ons-Extension-ff7139?style=flat-square&logo=firefox&logoColor=white" alt="Firefox Add-ons" />
  </a>
  <a href="https://github.com/DanialZaree/danDown/stargazers">
    <img src="https://img.shields.io/github/stars/DanialZaree/danDown?style=flat-square&color=eab308" alt="GitHub Stars" />
  </a>
  <a href="LICENSE-MIT">
    <img src="https://img.shields.io/github/license/DanialZaree/danDown?style=flat-square&color=64748b" alt="License" />
  </a>
</p>

<br />

<img src="./docs/store-assets/screenshot-1-1280x800.png" alt="danDown Desktop App & Browser Extension" width="880" />

</div>

<br />

---

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Dual-Engine Speed</h3>
      Multi-threaded chunked Rust HTTP/HTTPS engine paired with bundled <code>aria2c</code> for BitTorrent (<code>.torrent</code>), Magnet links, FTP, and SFTP.
    </td>
    <td width="50%" valign="top">
      <h3>Video &amp; Audio (1,000+ Sites)</h3>
      Bundled <code>yt-dlp</code> and <code>ffmpeg</code> with a 2-column quality picker for YouTube, SoundCloud, Bandcamp, Mixcloud, Audiomack, and more — including M4A &amp; 320 kbps MP3 audio extraction.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Native Browser Integration</h3>
      Official Chrome &amp; Firefox extensions with automatic download interception, interactive capture dialog, multi-link selection pill, floating stream button, and signed CDN filename detection.
    </td>
    <td width="50%" valign="top">
      <h3>Smart Auto-Categorization</h3>
      Automatically sorts every completed file into clean category folders under <code>danDown/</code> with zero manual organization.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Crash-Safe &amp; Resumable</h3>
      SQLite-backed chunk state survives crashes and restarts, with exponential backoff retries, named queues, batch link extraction, speed limits, scheduling, proxies, headers, and cookies.
    </td>
    <td width="50%" valign="top">
      <h3>Native UX &amp; Zero Telemetry</h3>
      Light &amp; Dark themes, live Internet &amp; Disk I/O telemetry graphs, system tray background mode, in-app updates, and zero tracking or analytics.
    </td>
  </tr>
</table>

---

## Installation

### macOS (Homebrew — Recommended)

```bash
brew install --cask danialzaree/tap/dandown
```

> The Homebrew cask handles Gatekeeper quarantine removal and ad-hoc signing automatically during installation.

### Direct Installers

Download the latest signed-workflow build from **[dandown.tech](https://dandown.tech)** or **[GitHub Releases](https://github.com/DanialZaree/danDown/releases/latest)**:

| Platform    | Architecture            | Installer / Package           |
| :---------- | :---------------------- | :---------------------------- |
| **Windows** | x64                     | `.exe` (NSIS) · `.msi`        |
| **macOS**   | Apple Silicon (`arm64`) | `_aarch64.dmg`                |
| **macOS**   | Intel (`x64`)           | `_x64.dmg`                    |
| **Linux**   | x64                     | `.AppImage` · `.deb` · `.rpm` |

<details>
<summary><strong>Manual macOS DMG &amp; Windows SmartScreen notes</strong></summary>

<br />

- **macOS (manual `.dmg` only):** Because danDown is not yet Apple-notarized, macOS may block the first launch when installed manually from a `.dmg`. After dragging `danDown (Beta).app` to `/Applications`, run:
  ```bash
  xattr -r -d com.apple.quarantine /Applications/danDown\ \(Beta\).app
  ```
- **Windows:** SmartScreen may warn on unsigned installers. Click **More info** → **Run anyway**.

</details>

---

## Browser Extensions

Pair the desktop app with the official browser extension for one-click interception and media detection:

| Browser                             | Store                                                                                                                               |
| :---------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| **Chrome, Edge, Brave, Opera, Arc** | [Install from Chrome Web Store](https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab) |
| **Firefox, Zen, LibreWolf**         | [Install from Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/dandown/)                                             |

> For local development, load `browser-extension/` unpacked via `chrome://extensions` or use **Settings → Open Extension Folder** inside danDown.

---

## Smart Folder Layout

By default, danDown automatically routes downloads into dedicated subdirectories inside your configured downloads folder:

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

---

## Architecture

| Layer              | Stack                              | Responsibility                                                                  |
| :----------------- | :--------------------------------- | :------------------------------------------------------------------------------ |
| **Core Engine**    | Rust + Tokio                       | Async chunked HTTP downloader, retry/backoff scheduler, and tray lifecycle      |
| **Sidecars**       | `aria2c`, `yt-dlp`, `ffmpeg`       | BitTorrent/Magnet/FTP downloads, 1,000+ site extraction, and audio/video muxing |
| **Browser Bridge** | Rust (`127.0.0.1:17890`)           | Localhost IPC with strict Origin validation (extension & Tauri origins only)    |
| **Desktop Shell**  | Tauri v2                           | Native cross-platform windowing, capabilities, and OS integration               |
| **Frontend**       | Next.js + Tailwind CSS + shadcn/ui | Responsive Light/Dark UI, live SVG speed/disk telemetry, and queue controls     |
| **Persistence**    | SQLite (`sqlx`)                    | Crash-safe download state, chunk metadata, and queue history                    |

---

## Privacy & Security

- **Zero Telemetry:** danDown does not collect usage analytics, download URLs, or personal data.
- **Local-Only Storage:** Download history, queues, and settings stay strictly on your machine in local SQLite storage.
- **Hardened Local Bridge:** The localhost extension bridge (`127.0.0.1:17890`) validates `Origin` headers and rejects external web origins with `403 Forbidden`.
- **Reproducible CI Builds:** Every release installer is built directly on GitHub Actions with published `SHA256SUMS.txt` checksums and GitHub build attestations.

---

## Build from Source

<details>
<summary><strong>Prerequisites (Rust, Node.js, Tauri v2)</strong></summary>

<br />

- **Rust (stable)** & `cargo`
- **Node.js 18+** & **pnpm**
- **Tauri v2 OS dependencies**:
  - **Windows:** Visual Studio Build Tools (MSVC) + WebView2 Runtime
  - **macOS:** Xcode Command Line Tools (`xcode-select --install`)
  - **Linux:** `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`

</details>

```bash
# 1. Clone & install dependencies
git clone https://github.com/DanialZaree/danDown.git
cd danDown
pnpm install

# 2. Run in development mode
pnpm tauri dev

# 3. Build production installers (output: src-tauri/target/release/bundle/)
pnpm tauri build

# 4. Package Chrome & Firefox browser extensions (output: dist/)
pnpm package:extension
```

---

## Contributing & License

Contributions, bug reports, and feature requests are welcome — feel free to open an [issue](https://github.com/DanialZaree/danDown/issues) or submit a pull request.

Dual-licensed under **[MIT](LICENSE-MIT)** or **[Apache-2.0](LICENSE-APACHE)** at your option.
