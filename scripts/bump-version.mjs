import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const nextVersion = (process.argv[2] || '').trim().replace(/^v/i, '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error('Usage: pnpm bump <semver>  (example: pnpm bump 0.2.9)');
  process.exit(1);
}

const root = process.cwd();

function replaceInFile(relPath, pattern, replacement) {
  const fullPath = path.join(root, relPath);
  const before = fs.readFileSync(fullPath, 'utf8');
  if (!pattern.test(before)) {
    throw new Error(`Pattern not found in ${relPath}`);
  }
  const after = before.replace(pattern, replacement);
  fs.writeFileSync(fullPath, after, 'utf8');
  console.log(`Updated ${relPath} -> ${nextVersion}`);
}

replaceInFile('package.json', /("version"\s*:\s*")[^"]+(")/, `$1${nextVersion}$2`);
replaceInFile('src-tauri/Cargo.toml', /(^version\s*=\s*")[^"]+(")/m, `$1${nextVersion}$2`);
replaceInFile('src-tauri/tauri.conf.json', /("version"\s*:\s*")[^"]+(")/, `$1${nextVersion}$2`);
replaceInFile(
  'app/settings/page.tsx',
  /(const \[currentVersion,\s*setCurrentVersion\]\s*=\s*useState\(')[^']+('\);)/,
  `$1${nextVersion}$2`,
);
replaceInFile(
  'lib/updater.ts',
  /(return\s+')\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(';)/,
  `$1${nextVersion}$2`,
);

try {
  execFileSync('cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml'], {
    cwd: root,
    stdio: 'inherit',
  });
} catch {
  console.warn('Warning: cargo check skipped or failed; run it to sync src-tauri/Cargo.lock.');
}

console.log(`\nVersion bumped to ${nextVersion}. Next steps to publish a release:`);
console.log(`  git add -A && git commit -m "chore: release v${nextVersion}"`);
console.log(`  git push origin main`);
console.log(`  git tag v${nextVersion} && git push origin v${nextVersion}`);
