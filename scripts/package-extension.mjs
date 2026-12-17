import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const extDir = path.join(root, 'browser-extension');
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });

function zipDirectory(sourceDir, zipPath) {
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
  if (process.platform === 'win32') {
    const srcEsc = sourceDir.replace(/'/g, "''");
    const dstEsc = zipPath.replace(/'/g, "''");
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem',
      `$src = (Resolve-Path '${srcEsc}').Path`,
      `$zip = [System.IO.Compression.ZipFile]::Open('${dstEsc}', [System.IO.Compression.ZipArchiveMode]::Create)`,
      'try {',
      '  Get-ChildItem -Path $src -Recurse -File | ForEach-Object {',
      '    $rel = $_.FullName.Substring($src.Length).TrimStart("\\", "/").Replace("\\", "/")',
      '    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null',
      '  }',
      '} finally {',
      '  $zip.Dispose()',
      '}',
    ].join('; ');
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: sourceDir, stdio: 'inherit' });
  }
}

function packageBrowser(target) {
  const isFirefox = target === 'firefox';
  const manifestFile = isFirefox ? 'manifest.firefox.json' : 'manifest.json';
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, manifestFile), 'utf8'));

  if (!isFirefox && (manifest.description || '').length > 132) {
    throw new Error(
      `Chrome Web Store description limit exceeded (${manifest.description.length}/132 chars)`,
    );
  }

  const zipName = `dandown-extension-${target}-v${manifest.version}.zip`;
  const zipPath = path.join(outDir, zipName);
  const stagingDir = fs.mkdtempSync(path.join(outDir, `ext-${target}-stage-`));

  try {
    for (const entry of fs.readdirSync(extDir, { withFileTypes: true })) {
      if (entry.name === 'manifest.firefox.json') continue;
      if (isFirefox && entry.name === 'manifest.json') continue;
      fs.cpSync(path.join(extDir, entry.name), path.join(stagingDir, entry.name), {
        recursive: true,
      });
    }
    if (isFirefox) {
      fs.copyFileSync(
        path.join(extDir, 'manifest.firefox.json'),
        path.join(stagingDir, 'manifest.json'),
      );
    }
    zipDirectory(stagingDir, zipPath);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  console.log(`Packaged ${target} extension zip: ${zipPath}`);
}

const onlyArg = process.argv[2];
if (onlyArg === 'chrome' || onlyArg === 'firefox') {
  packageBrowser(onlyArg);
} else {
  packageBrowser('chrome');
  packageBrowser('firefox');
}
