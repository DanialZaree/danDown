import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLogoSvg } from './generate-icons.mjs';

const root = process.cwd();
const chromeCandidates = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];
const browserBin = chromeCandidates.find((p) => fs.existsSync(p));
if (!browserBin) {
  throw new Error('Could not find Chrome or Edge for high-DPI rendering.');
}

const sidebarLogoSvg = buildLogoSvg({
  size: 256,
  inset: 0,
  bgFill: '#17171A',
  markScale: 0.56,
  opticalYOffsetRatio: 0.008,
});

const headerLogoSvg = buildLogoSvg({
  size: 256,
  inset: 0,
  bgFill: '#111113',
  markScale: 0.58,
  opticalYOffsetRatio: 0.008,
});

const dmgLogoSvg = buildLogoSvg({
  size: 256,
  inset: 0,
  bgFill: '#1A1A1E',
  markScale: 0.57,
  opticalYOffsetRatio: 0.008,
});

function convertPngToBmp24(inPng, outBmp, width, height) {
  const inEsc = inPng.replace(/'/g, "''");
  const outEsc = outBmp.replace(/'/g, "''");
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    `$src = [System.Drawing.Image]::FromFile('${inEsc}')`,
    `$dst = New-Object System.Drawing.Bitmap(${width}, ${height}, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)`,
    '$g = [System.Drawing.Graphics]::FromImage($dst)',
    '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
    '$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
    '$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
    `$g.DrawImage($src, 0, 0, ${width}, ${height})`,
    `$dst.Save('${outEsc}', [System.Drawing.Imaging.ImageFormat]::Bmp)`,
    '$g.Dispose(); $dst.Dispose(); $src.Dispose()',
  ].join('; ');
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    stdio: 'inherit',
  });
}

function renderHtmlToPng(html, cssWidth, cssHeight, scale, outPngPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandown-art-'));
  const htmlPath = path.join(tmpDir, 'art.html');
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
        `--force-device-scale-factor=${scale}`,
        `--window-size=${cssWidth},${cssHeight}`,
        `--screenshot=${outPngPath}`,
        fileUrl,
      ],
      { stdio: 'pipe' },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const BASE_FONT = `'Segoe UI Variable Display', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;

// 1. Windows NSIS Sidebar (164 x 314) — crisp obsidian studio design, zero noise slop
const sidebarHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 164px;
    height: 314px;
    overflow: hidden;
    background: #0B0B0C;
    font-family: ${BASE_FONT};
    -webkit-font-smoothing: antialiased;
    color: #FFFFFF;
  }
  .canvas {
    position: relative;
    width: 164px;
    height: 314px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: 46px 16px 24px;
    background:
      radial-gradient(140px 120px at 50% 24%, rgba(255, 255, 255, 0.085) 0%, rgba(255, 255, 255, 0.02) 48%, rgba(11, 11, 12, 0) 100%),
      linear-gradient(180deg, #101012 0%, #0A0A0B 55%, #070708 100%);
  }
  /* Ultra-subtle precision architectural dot grid */
  .grid {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255, 255, 255, 0.075) 0.75px, transparent 0.75px);
    background-size: 14px 14px;
    -webkit-mask-image: radial-gradient(ellipse 85% 60% at 50% 34%, black 0%, transparent 100%);
    mask-image: radial-gradient(ellipse 85% 60% at 50% 34%, black 0%, transparent 100%);
  }
  .right-hairline {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 1px;
    background: linear-gradient(180deg, rgba(255,255,255,0.06), rgba(255,255,255,0.14) 50%, rgba(255,255,255,0.05));
  }
  .center {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    margin-top: 24px;
  }
  .badge {
    width: 62px;
    height: 62px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 14px 28px rgba(0, 0, 0, 0.78));
  }
  .badge svg {
    width: 62px;
    height: 62px;
    display: block;
  }
  .brand {
    margin-top: 18px;
    font-size: 21px;
    font-weight: 600;
    letter-spacing: -0.035em;
    line-height: 1.1;
    color: #FAFAFA;
  }
  .sub {
    margin-top: 5px;
    font-size: 10.5px;
    font-weight: 400;
    letter-spacing: 0.01em;
    color: #82828A;
  }
  .footer {
    position: relative;
    z-index: 2;
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .rule {
    width: 36px;
    height: 1px;
    background: rgba(255, 255, 255, 0.12);
  }
  .domain {
    font-size: 9.5px;
    font-weight: 500;
    letter-spacing: 0.04em;
    color: #63636B;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="grid"></div>
    <div class="right-hairline"></div>
    <div class="center">
      <div class="badge">${sidebarLogoSvg}</div>
      <div class="brand">danDown</div>
      <div class="sub">Download Manager</div>
    </div>
    <div class="footer">
      <div class="rule"></div>
      <div class="domain">dandown.tech</div>
    </div>
  </div>
</body>
</html>`;

// 2. Windows NSIS Header (150 x 57) — seamless crisp white header blending naturally into NSIS Modern UI 2
const headerHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 150px;
    height: 57px;
    overflow: hidden;
    background: #FFFFFF;
    font-family: ${BASE_FONT};
    -webkit-font-smoothing: antialiased;
  }
  .canvas {
    width: 150px;
    height: 57px;
    background: #FFFFFF;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0 14px 0 8px;
    gap: 9px;
  }
  .badge {
    width: 31px;
    height: 31px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.15));
  }
  .badge svg {
    width: 31px;
    height: 31px;
    display: block;
  }
  .wordmark {
    display: flex;
    flex-direction: column;
    justify-content: center;
  }
  .name {
    font-size: 14.5px;
    font-weight: 700;
    letter-spacing: -0.03em;
    color: #0D0D0F;
    line-height: 1.05;
  }
  .sub {
    margin-top: 2px;
    font-size: 8.5px;
    font-weight: 500;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #71717A;
    line-height: 1;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="badge">${headerLogoSvg}</div>
    <div class="wordmark">
      <div class="name">danDown</div>
      <div class="sub">Setup</div>
    </div>
  </div>
</body>
</html>`;

// 3. macOS DMG Background (660 x 400 @ 2x = 1320 x 800 Retina)
// Icon centers in tauri.conf.json: appPosition (180, 210), applicationFolderPosition (480, 210)
const dmgHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 660px;
    height: 400px;
    overflow: hidden;
    background: #0A0A0B;
    font-family: ${BASE_FONT};
    -webkit-font-smoothing: antialiased;
    color: #FFFFFF;
  }
  .canvas {
    position: relative;
    width: 660px;
    height: 400px;
    background:
      radial-gradient(460px 260px at 50% 0%, rgba(255, 255, 255, 0.075) 0%, rgba(255, 255, 255, 0.015) 55%, rgba(10, 10, 11, 0) 100%),
      linear-gradient(180deg, #0F0F11 0%, #09090A 100%);
  }
  .grid {
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255, 255, 255, 0.065) 0.8px, transparent 0.8px);
    background-size: 20px 20px;
    -webkit-mask-image: radial-gradient(ellipse 72% 68% at 50% 48%, black 0%, transparent 100%);
    mask-image: radial-gradient(ellipse 72% 68% at 50% 48%, black 0%, transparent 100%);
  }
  .topbar {
    position: absolute;
    top: 34px;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    z-index: 2;
  }
  .mini-badge {
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 4px 12px rgba(0, 0, 0, 0.5));
  }
  .mini-badge svg {
    width: 28px;
    height: 28px;
    display: block;
  }
  .title {
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.03em;
    color: #F4F4F5;
  }
  /* Subtle architectural icon pedestals aligned to (180,210) and (480,210) */
  .slot {
    position: absolute;
    top: 138px;
    width: 144px;
    height: 144px;
    border-radius: 28px;
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.035) 0%, rgba(255, 255, 255, 0.012) 100%);
    border: 1px solid rgba(255, 255, 255, 0.085);
    box-shadow:
      0 18px 40px rgba(0, 0, 0, 0.45),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
    z-index: 1;
  }
  .slot-left { left: 108px; }
  .slot-right { left: 408px; }
  .arrow-wrap {
    position: absolute;
    top: 192px;
    left: 294px;
    width: 72px;
    height: 36px;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 2;
  }
  .arrow-pill {
    width: 44px;
    height: 44px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.11);
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .hint {
    position: absolute;
    bottom: 34px;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 12.5px;
    font-weight: 450;
    letter-spacing: -0.005em;
    color: #8A8A94;
    z-index: 2;
  }
  .hint strong {
    color: #E4E4E7;
    font-weight: 500;
  }
</style>
</head>
<body>
  <div class="canvas">
    <div class="grid"></div>
    <div class="topbar">
      <div class="mini-badge">${dmgLogoSvg}</div>
      <span class="title">danDown</span>
    </div>

    <div class="slot slot-left"></div>
    <div class="arrow-wrap">
      <div class="arrow-pill">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#E4E4E7" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 12h14" />
          <path d="m13 6 6 6-6 6" />
        </svg>
      </div>
    </div>
    <div class="slot slot-right"></div>

    <div class="hint">Drag <strong>danDown</strong> into <strong>Applications</strong> to install</div>
  </div>
</body>
</html>`;

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dandown-out-'));
  try {
    // 1. Sidebar BMP (render at 4x = 656x1256, HighQualityBicubic downsample to exact 164x314 24-bit BMP)
    const sidebarHiPng = path.join(tmpDir, 'sidebar-4x.png');
    renderHtmlToPng(sidebarHtml, 164, 314, 4, sidebarHiPng);
    const sidebarBmpPath = path.join(root, 'src-tauri', 'windows', 'sidebar.bmp');
    convertPngToBmp24(sidebarHiPng, sidebarBmpPath, 164, 314);
    console.log('Generated:', sidebarBmpPath, '(164x314 24-bit BMP)');

    // 2. Header BMP (render at 4x = 600x228, HighQualityBicubic downsample to exact 150x57 24-bit BMP)
    const headerHiPng = path.join(tmpDir, 'header-4x.png');
    renderHtmlToPng(headerHtml, 150, 57, 4, headerHiPng);
    const headerBmpPath = path.join(root, 'src-tauri', 'windows', 'header.bmp');
    convertPngToBmp24(headerHiPng, headerBmpPath, 150, 57);
    console.log('Generated:', headerBmpPath, '(150x57 24-bit BMP)');

    // 3. macOS DMG Background (render at 2x = 1320x800 crisp Retina PNG directly)
    const dmgOutPath = path.join(root, 'src-tauri', 'icons', 'dmg-background.png');
    renderHtmlToPng(dmgHtml, 660, 400, 2, dmgOutPath);
    console.log('Generated:', dmgOutPath, '(1320x800 Retina PNG)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
