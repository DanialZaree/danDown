# danDown Project Rules & Release Workflow

## Release & Versioning

- Always use `pnpm bump <semver>` (e.g., `pnpm bump 0.2.9`) to keep all 5 version files (`package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `app/settings/page.tsx`, `lib/updater.ts`) and `src-tauri/Cargo.lock` in sync.
- Releases are built and published **only** via `.github/workflows/release.yml` when pushing a version tag (`git tag vX.Y.Z && git push origin vX.Y.Z`) or triggering `workflow_dispatch`.
- Normal commits to `main` (including `docs/` updates for GitHub Pages) must never trigger app installer builds.
- After cutting a release:
  1. `pnpm bump <semver>`
  2. `git add -A && git commit -m "chore: release v<semver>" && git push origin main`
  3. `git tag v<semver> && git push origin v<semver>`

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
