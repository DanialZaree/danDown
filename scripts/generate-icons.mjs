import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ferrixRoot = process.cwd();
const siteRoot = path.resolve(ferrixRoot, '..', 'dandown');

const chromeCandidates = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const browserBin = chromeCandidates.find((p) => fs.existsSync(p));
if (!browserBin) {
  throw new Error('Could not find Chrome or Edge for icon rendering.');
}

const MARK_PATH = 'M0 99.329L100 200L200 99.329L101.333 99.329L200 0L0 0L98.667 99.329L0 99.329Z';

/**
 * Exact G2-continuous Apple iOS/macOS squircle SVG path.
 * Uses Apple HIG corner radius ratio (22.37%) and 60% corner smoothing with
 * mathematically exact curvature continuity (kappa=0 at flat edges, kappa=1/R at arcs).
 */
export function buildAppleSquirclePath(size, inset = 0, radiusRatio = 0.2237, smoothing = 0.6) {
  const x0 = inset;
  const y0 = inset;
  const W = size - inset * 2;
  const x1 = x0 + W;
  const y1 = y0 + W;
  const R = W * radiusRatio;
  const p = (1 + smoothing) * R;
  const alpha = (Math.PI / 4) * smoothing;
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);
  const bX = R * (1 - sinA);
  const bY = R * (1 - cosA);
  const b = bY / sinA;
  const c2 = bX + b * cosA;
  const L = (3 * b * b) / (2 * R * sinA);
  const c1 = c2 + L;
  const f = (n) => Number(n.toFixed(3));

  return [
    `M ${f(x0 + p)} ${f(y0)}`,
    `L ${f(x1 - p)} ${f(y0)}`,
    `C ${f(x1 - c1)} ${f(y0)} ${f(x1 - c2)} ${f(y0)} ${f(x1 - bX)} ${f(y0 + bY)}`,
    `A ${f(R)} ${f(R)} 0 0 1 ${f(x1 - bY)} ${f(y0 + bX)}`,
    `C ${f(x1)} ${f(y0 + c2)} ${f(x1)} ${f(y0 + c1)} ${f(x1)} ${f(y0 + p)}`,
    `L ${f(x1)} ${f(y1 - p)}`,
    `C ${f(x1)} ${f(y1 - c1)} ${f(x1)} ${f(y1 - c2)} ${f(x1 - bY)} ${f(y1 - bX)}`,
    `A ${f(R)} ${f(R)} 0 0 1 ${f(x1 - bX)} ${f(y1 - bY)}`,
    `C ${f(x1 - c2)} ${f(y1)} ${f(x1 - c1)} ${f(y1)} ${f(x1 - p)} ${f(y1)}`,
    `L ${f(x0 + p)} ${f(y1)}`,
    `C ${f(x0 + c1)} ${f(y1)} ${f(x0 + c2)} ${f(y1)} ${f(x0 + bX)} ${f(y1 - bY)}`,
    `A ${f(R)} ${f(R)} 0 0 1 ${f(x0 + bY)} ${f(y1 - bX)}`,
    `C ${f(x0)} ${f(y1 - c2)} ${f(x0)} ${f(y1 - c1)} ${f(x0)} ${f(y1 - p)}`,
    `L ${f(x0)} ${f(y0 + p)}`,
    `C ${f(x0)} ${f(y0 + c1)} ${f(x0)} ${f(y0 + c2)} ${f(x0 + bY)} ${f(y0 + bX)}`,
    `A ${f(R)} ${f(R)} 0 0 1 ${f(x0 + bX)} ${f(y0 + bY)}`,
    `C ${f(x0 + c2)} ${f(y0)} ${f(x0 + c1)} ${f(y0)} ${f(x0 + p)} ${f(y0)}`,
    'Z',
  ].join(' ');
}

export function buildLogoSvg({
  size = 1024,
  inset = 32,
  bgFill = '#111113',
  markScale = 0.55,
  opticalYOffsetRatio = 0.008,
} = {}) {
  const squircle = buildAppleSquirclePath(size, inset);
  const innerSize = size - inset * 2;
  const markSize = innerSize * markScale;
  const scale = Number((markSize / 200).toFixed(5));
  const tx = Number(((size - markSize) / 2).toFixed(3));
  const ty = Number(((size - markSize) / 2 + innerSize * opticalYOffsetRatio).toFixed(3));

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" fill="none">
  <path d="${squircle}" fill="${bgFill}" />
  <g transform="translate(${tx} ${ty}) scale(${scale})">
    <path d="${MARK_PATH}" fill-rule="evenodd" clip-rule="evenodd" fill="#FFFFFF" />
  </g>
</svg>
`;
}

function renderSvgToPng(svg, pxSize, outPngPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandown-icon-'));
  const htmlPath = path.join(tmpDir, 'icon.html');
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${pxSize}px; height: ${pxSize}px; overflow: hidden; background: transparent; }
  svg { display: block; width: ${pxSize}px; height: ${pxSize}px; }
</style>
</head>
<body>${svg}</body>
</html>`;
  fs.writeFileSync(htmlPath, html, 'utf8');
  const fileUrl = `file:///${htmlPath.replace(/\\/g, '/')}`;

  try {
    execFileSync(
      browserBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--default-background-color=00000000',
        '--force-device-scale-factor=1',
        `--window-size=${pxSize},${pxSize}`,
        `--screenshot=${outPngPath}`,
        fileUrl,
      ],
      { stdio: 'pipe' },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function resizePng(inPng, outPng, pxSize) {
  const inEsc = inPng.replace(/'/g, "''");
  const outEsc = outPng.replace(/'/g, "''");
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    `$src = [System.Drawing.Image]::FromFile('${inEsc}')`,
    `$dst = New-Object System.Drawing.Bitmap(${pxSize}, ${pxSize}, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)`,
    '$g = [System.Drawing.Graphics]::FromImage($dst)',
    '$g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy',
    '$g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality',
    '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
    '$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    `$g.DrawImage($src, 0, 0, ${pxSize}, ${pxSize})`,
    `$dst.Save('${outEsc}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '$g.Dispose(); $dst.Dispose(); $src.Dispose()',
  ].join('; ');
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    stdio: 'inherit',
  });
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandown-master-'));
  try {
    // 1. Render crisp 1024x1024 master PNG (3.125% margin, pure #111113 Apple squircle, zero border)
    const masterSvg = buildLogoSvg({
      size: 1024,
      inset: 32,
      bgFill: '#111113',
      markScale: 0.55,
      opticalYOffsetRatio: 0.006,
    });
    const master1024 = path.join(tmpDir, 'master-1024.png');
    renderSvgToPng(masterSvg, 1024, master1024);

    // 2. Run `pnpm tauri icon` to regenerate ALL src-tauri/icons/* (icon.png, icon.ico, icon.icns, Store, iOS, Android)
    console.log('Running pnpm tauri icon...');
    execFileSync('cmd.exe', ['/c', 'pnpm', 'tauri', 'icon', master1024], {
      cwd: ferrixRoot,
      stdio: 'inherit',
    });

    // Ensure src-tauri/icons/icon.png is crisp 512x512 (tauri icon outputs 512x512)
    // 3. Copy / resize to Ferrix public/logo.png (512), docs/logo.png (512), app/icon.png (128)
    resizePng(master1024, path.join(ferrixRoot, 'public', 'logo.png'), 512);
    resizePng(master1024, path.join(ferrixRoot, 'docs', 'logo.png'), 512);
    resizePng(master1024, path.join(ferrixRoot, 'app', 'icon.png'), 128);

    // 4. Browser extension icons (16, 32, 48, 128) — full-bleed tiny inset (2%) so toolbar icon stays crisp & bold
    const extSvg = buildLogoSvg({
      size: 512,
      inset: 8,
      bgFill: '#111113',
      markScale: 0.57,
      opticalYOffsetRatio: 0.006,
    });
    const extMaster = path.join(tmpDir, 'ext-512.png');
    renderSvgToPng(extSvg, 512, extMaster);
    for (const sz of [16, 32, 48, 128]) {
      resizePng(
        extMaster,
        path.join(ferrixRoot, 'browser-extension', 'icons', `icon${sz}.png`),
        sz,
      );
    }
    console.log('Updated browser-extension/icons/icon{16,32,48,128}.png');

    // 5. Website (dandownSite) icons if sibling directory exists
    if (fs.existsSync(siteRoot)) {
      const faviconSvg = buildLogoSvg({
        size: 256,
        inset: 0,
        bgFill: '#111113',
        markScale: 0.58,
        opticalYOffsetRatio: 0.008,
      });
      fs.writeFileSync(path.join(siteRoot, 'app', 'icon.svg'), faviconSvg, 'utf8');
      resizePng(master1024, path.join(siteRoot, 'public', 'logo.png'), 512);
      fs.copyFileSync(
        path.join(ferrixRoot, 'src-tauri', 'icons', 'icon.ico'),
        path.join(siteRoot, 'app', 'favicon.ico'),
      );
      console.log('Updated dandownSite app/icon.svg, app/favicon.ico, public/logo.png');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
