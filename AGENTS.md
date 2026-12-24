# danDown Project Rules & Release Workflow

## Release & Versioning (STRICT — Every Step Mandatory)

A version upgrade is **NEVER complete** until the desktop app, GitHub Release, `dandown.tech` website + changelog, and Homebrew tap are all updated and verified live.

### 1. App Repo (`c:\Users\dani1\Ferrix` -> `DanialZaree/danDown`)

- Always use `pnpm bump <semver>` (e.g., `pnpm bump 0.5.2`) to keep all 5 version files (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `app/settings/page.tsx`, `lib/updater.ts`) and `src-tauri/Cargo.lock` in sync.
- If `browser-extension/` changed, bump the version in **both** `browser-extension/manifest.json` and `browser-extension/manifest.firefox.json` to match before tagging.
- Verify `pnpm exec tsc --noEmit` and `cargo check` (in `src-tauri/`) pass with zero errors.
- Releases are built and published **only** via `.github/workflows/release.yml` when pushing a version tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) or triggering `workflow_dispatch`. Normal commits to `main` (including `docs/` updates for GitHub Pages) must never trigger app installer builds.
- Cut and push the release:
  1. `pnpm bump <semver>`
  2. `git add -A && git commit -m "chore: release v<semver>" && git push origin main`
  3. `git tag v<semver> && git push origin v<semver>`
- **Verify CI**: Wait for `.github/workflows/release.yml` on tag `v<semver>` to finish with `conclusion: success` and confirm the GitHub Release `v<semver>` is published with all installers (`.exe`, `.msi`, `_aarch64.dmg`, `_x64.dmg`, `.AppImage`, `.deb`, `.rpm`), extension zips, and `SHA256SUMS.txt`.

### 2. Website, Changelog & `version.json` (`C:\Users\dani1\danDown` -> `DanialZaree/dandownSite` / `dandown.tech`)

- Do **not** assume the automated dispatch or hourly cron ran — always sync and verify directly after the GitHub Release is published:
  1. `git pull --rebase origin main`
  2. `pnpm sync:releases` (updates **both** `data/releases.json` and `public/version.json` with `v<semver>` assets, sizes, URLs, and changelog entry)
  3. Inspect `data/releases.json` to ensure the new `v<semver>` changelog entry has clear, accurate `summary` and `highlights`, and that `chromeStoreUrl` and `firefoxStoreUrl` are intact. Confirm `public/version.json` matches `"version": "<semver>"` and includes all desktop installer assets.
  4. Run `pnpm build` and confirm all static routes (including `/sitemap.xml` and JSON-LD `softwareVersion`/`dateModified`) compile with zero errors.
  5. Commit and push both `data/releases.json` and `public/version.json` to `origin main`, then verify `https://dandown.tech` serves `v<semver>`, `/changelog` lists `v<semver>`, and `https://dandown.tech/version.json` returns `"version": "<semver>"`.

### 3. Homebrew Tap (`C:\Users\dani1\homebrew-tap` -> `DanialZaree/homebrew-tap`)

- Do **not** assume CI updated the tap — always verify and update `Casks/dandown.rb` after `SHA256SUMS.txt` is published on GitHub Releases:
  1. `git pull --rebase origin main`
  2. Update `Casks/dandown.rb` `version "<semver>"` and both `sha256 arm:` (`_aarch64.dmg`) and `intel:` (`_x64.dmg`) directly from the published `v<semver>` `SHA256SUMS.txt`.
  3. Confirm the DMG URLs match the actual GitHub Release asset URLs (`danDown.Beta._<semver>_<arch>.dmg`) and `app "danDown (Beta).app"` matches `productName` in `src-tauri/tauri.conf.json`.
  4. Never use deprecated Homebrew flags like `--no-quarantine` in docs, website, or README (the cask `postflight` already runs `/usr/bin/xattr -cr` and `/usr/bin/codesign`).
  5. Commit and push `Casks/dandown.rb` to `origin main`.

### 4. Docs & Store Links Sanity Check

- Confirm `README.md`, `docs/index.html`, `dandown.tech`, and `homebrew-tap/README.md` all use the current install commands (`brew install --cask danialzaree/tap/dandown`) and both store URLs (Chrome Web Store + Firefox Add-ons).

## Browser Extensions

- Chrome Web Store listing: `https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab`
- Firefox Add-ons listing: `https://addons.mozilla.org/en-US/firefox/addon/dandown/`
- Run `pnpm package:extension` to build both `dist/dandown-extension-chrome-v*.zip` (Chrome/Edge/Brave/Opera) and `dist/dandown-extension-firefox-v*.zip` (Firefox).
- Keep `browser-extension/manifest.json` Chrome MV3 compliant: `"background": { "service_worker": "background.js" }` only (no `"scripts"`), description <= 132 characters, no unused permissions, and no `browser_specific_settings` (Firefox specifics stay in `browser-extension/manifest.firefox.json`).
- Never use `"IDM"` or `"IDM-style"` wording in extension descriptions, UI, or docs.

## Branding & File Structure

- Never commit `Ferrix` artifacts, `.rar`, or `.zip` files into git history.
- The real danDown logo (`src-tauri/icons/icon.png`) is two solid white downward triangles inside a borderless matte dark (`#111113`) Apple continuous squircle.
- Downloads auto-categorize by default into `danDown/video`, `danDown/img`, `danDown/audio`, `danDown/archives`, `danDown/programs`, `danDown/documents`, and `danDown/other`.
- Keep the minimal original design of `docs/index.html` for `https://danialzaree.github.io/downdan/`.
