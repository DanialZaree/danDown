import {
  FileText,
  ImageIcon,
  VideoIcon,
  Archive,
  Music,
  Code,
  FileIcon,
  Database,
  Presentation,
  FileSpreadsheet,
  FileCog,
  FileKey,
  FileLock2,
} from '@/components/icons';

import type { JSX } from 'react';

const iconClass = 'w-4 h-4';

const contains = (s: string, ...subs: string[]) => subs.some((x) => s.includes(x));

const EXT_TO_MIME: Record<string, string> = {
  // Video
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mkv: 'video/x-matroska',
  webm: 'video/webm',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  vob: 'video/dvd',
  '3gp': 'video/3gpp',
  ogv: 'video/ogg',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  m3u8: 'video/mp4',
  mpd: 'video/mp4',
  // Images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  heic: 'image/heic',
  heif: 'image/heif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  raw: 'image/x-raw',
  cr2: 'image/x-canon-cr2',
  nef: 'image/x-nikon-nef',
  arw: 'image/x-sony-arw',
  dng: 'image/x-adobe-dng',
  // Audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  opus: 'audio/opus',
  wma: 'audio/x-ms-wma',
  aiff: 'audio/aiff',
  alac: 'audio/alac',
  mid: 'audio/midi',
  midi: 'audio/midi',
  // Archives
  zip: 'application/zip',
  rar: 'application/x-rar-compressed',
  '7z': 'application/x-7z-compressed',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  bz2: 'application/x-bzip2',
  tbz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  txz: 'application/x-xz',
  zst: 'application/zstd',
  lz4: 'application/x-lz4',
  iso: 'application/x-iso9660-image',
  img: 'application/x-raw-disk-image',
  cab: 'application/vnd.ms-cab-compressed',
  torrent: 'application/x-bittorrent',
  // Programs
  exe: 'application/x-msdownload',
  msi: 'application/x-msi',
  msix: 'application/msix',
  appx: 'application/appx',
  dmg: 'application/x-apple-diskimage',
  pkg: 'application/x-newton-compatible-pkg',
  deb: 'application/x-deb',
  rpm: 'application/x-rpm',
  appimage: 'application/x-appimage',
  apk: 'application/vnd.android.package-archive',
  aab: 'application/x-authorware-bin',
  bat: 'application/x-bat',
  sh: 'text/x-shellscript',
  run: 'application/x-executable',
  // Documents & Data
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  epub: 'application/epub+zip',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  csv: 'text/csv',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
  json: 'application/json',
  jsonl: 'application/json',
  ndjson: 'application/json',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'text/toml',
  ini: 'text/ini',
  xml: 'text/xml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  scss: 'text/scss',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',
  tsx: 'text/tsx',
  jsx: 'text/jsx',
  py: 'text/x-python',
  rs: 'text/x-rust',
  go: 'text/x-go',
  c: 'text/x-c',
  cpp: 'text/x-c++',
  h: 'text/x-c',
  hpp: 'text/x-c++',
  java: 'text/x-java',
  cs: 'text/x-csharp',
  php: 'text/x-php',
  rb: 'text/x-ruby',
  sql: 'application/sql',
  sqlite: 'application/x-sqlite3',
  sqlite3: 'application/x-sqlite3',
  db: 'application/x-sqlite3',
};

const GENERIC_MIME_SET = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/unknown',
  'application/force-download',
  'application/x-download',
  'unknown',
]);

export function inferMimeFromFilename(fileName?: string, extension?: string): string | null {
  const fromName =
    fileName && fileName.includes('.') ? fileName.split('.').pop()?.trim().toLowerCase() : '';
  const fromExt = extension?.trim().replace(/^\./, '').toLowerCase() || '';
  const ext = fromName && fromName !== 'bin' && fromName !== 'tmp' ? fromName : fromExt || fromName;
  if (!ext) return null;
  return EXT_TO_MIME[ext] ?? null;
}

export function resolveEffectiveMime(
  contentType?: string,
  fileName?: string,
  extension?: string,
): string {
  const raw = (contentType || '').split(';')[0].trim().toLowerCase();
  const inferred = inferMimeFromFilename(fileName, extension);
  // Prefer a clear, known file extension over stale/generic server content-type headers
  if (inferred) {
    return inferred;
  }
  if (GENERIC_MIME_SET.has(raw)) {
    return 'application/octet-stream';
  }
  return raw || 'application/octet-stream';
}

export function iconForMime(mimeRaw?: string): JSX.Element {
  const mime = (mimeRaw || '').toLowerCase();

  if (mime.startsWith('image/')) return <ImageIcon className={iconClass} />;

  if (
    mime.startsWith('video/') ||
    mime === 'application/mp4' ||
    mime === 'application/x-matroska'
  ) {
    return <VideoIcon className={iconClass} />;
  }

  if (mime.startsWith('audio/') || mime === 'application/ogg') {
    return <Music className={iconClass} />;
  }

  if (
    contains(
      mime,
      'zip',
      'rar',
      '7z',
      'x-7z-compressed',
      'x-rar-compressed',
      'x-tar',
      'x-gtar',
      'x-gzip',
      'x-bzip',
      'x-bzip2',
      'zstd',
      'xz',
      'bittorrent',
      'iso9660',
      'raw-disk-image',
      'ms-cab-compressed',
    )
  ) {
    return <Archive className={iconClass} />;
  }

  if (mime === 'application/pdf') return <FileText className={iconClass} />;

  if (contains(mime, 'msword', 'vnd.openxmlformats-officedocument.wordprocessingml')) {
    return <FileText className={iconClass} />;
  }
  if (contains(mime, 'vnd.ms-excel', 'vnd.openxmlformats-officedocument.spreadsheetml')) {
    return <FileSpreadsheet className={iconClass} />;
  }
  if (contains(mime, 'vnd.ms-powerpoint', 'vnd.openxmlformats-officedocument.presentationml')) {
    return <Presentation className={iconClass} />;
  }

  if (mime.startsWith('text/') || contains(mime, 'markdown', 'rtf')) {
    if (
      contains(
        mime,
        'javascript',
        'typescript',
        'tsx',
        'jsx',
        'css',
        'scss',
        'html',
        'xml',
        'yaml',
        'yml',
        'toml',
        'x-shellscript',
      )
    ) {
      return <Code className={iconClass} />;
    }
    return <FileText className={iconClass} />;
  }

  if (contains(mime, 'json')) return <Code className={iconClass} />;
  if (contains(mime, 'yaml', 'yml', 'toml', 'ini')) return <FileCog className={iconClass} />;
  if (contains(mime, 'pgp-signature', 'x-pem-file', 'pkcs', 'x-x509'))
    return <FileKey className={iconClass} />;
  if (contains(mime, 'pkcs7-signature')) return <FileLock2 className={iconClass} />;

  if (
    contains(
      mime,
      'x-python',
      'x-rust',
      'x-go',
      'x-c',
      'x-c++',
      'x-java',
      'x-csharp',
      'x-php',
      'x-ruby',
    )
  ) {
    return <Code className={iconClass} />;
  }

  if (
    contains(
      mime,
      'x-sqlite3',
      'vnd.sqlite3',
      'sql',
      'x-msaccess',
      'x-dbf',
      'x-parquet',
      'x-feather',
    )
  ) {
    return <Database className={iconClass} />;
  }

  if (
    contains(
      mime,
      'x-msdownload',
      'x-dosexec',
      'x-msi',
      'msix',
      'appx',
      'x-apple-diskimage',
      'x-newton-compatible-pkg',
      'x-deb',
      'x-rpm',
      'vnd.android.package-archive',
      'x-appimage',
      'x-bat',
      'x-executable',
    )
  ) {
    return <FileCog className={iconClass} />;
  }

  return <FileIcon className={iconClass} />;
}

export function labelForMime(mimeRaw?: string): string {
  const mime = (mimeRaw || '').toLowerCase();

  if (mime.startsWith('image/')) return 'Images';
  if (
    mime.startsWith('video/') ||
    mime === 'application/mp4' ||
    mime === 'application/x-matroska'
  ) {
    return 'Videos';
  }
  if (mime.startsWith('audio/') || mime === 'application/ogg') return 'Audio';

  if (
    contains(
      mime,
      'zip',
      'rar',
      '7z',
      'x-7z-compressed',
      'x-rar-compressed',
      'x-tar',
      'x-gtar',
      'x-gzip',
      'x-bzip',
      'x-bzip2',
      'zstd',
      'xz',
      'bittorrent',
      'iso9660',
      'raw-disk-image',
      'ms-cab-compressed',
    )
  )
    return 'Archives';

  if (mime === 'application/pdf') return 'PDFs';

  if (contains(mime, 'msword', 'vnd.openxmlformats-officedocument.wordprocessingml'))
    return 'Documents';

  if (contains(mime, 'vnd.ms-excel', 'vnd.openxmlformats-officedocument.spreadsheetml'))
    return 'Spreadsheets';

  if (contains(mime, 'vnd.ms-powerpoint', 'vnd.openxmlformats-officedocument.presentationml'))
    return 'Presentations';

  if (contains(mime, 'json')) return 'Data / JSON';
  if (contains(mime, 'yaml', 'yml', 'toml', 'ini')) return 'Config';
  if (
    contains(
      mime,
      'javascript',
      'typescript',
      'tsx',
      'jsx',
      'x-python',
      'x-rust',
      'x-go',
      'x-c',
      'x-c++',
      'x-java',
      'x-csharp',
      'x-php',
      'x-ruby',
      'x-shellscript',
      'html',
      'css',
      'scss',
    )
  )
    return 'Code';

  if (mime.startsWith('text/') || contains(mime, 'markdown', 'rtf', 'xml', 'epub', 'mobipocket'))
    return 'Documents';

  if (
    contains(
      mime,
      'x-sqlite3',
      'vnd.sqlite3',
      'sql',
      'x-msaccess',
      'x-dbf',
      'x-parquet',
      'x-feather',
    )
  )
    return 'Databases';

  if (
    contains(
      mime,
      'x-msdownload',
      'x-dosexec',
      'x-msi',
      'msix',
      'appx',
      'x-apple-diskimage',
      'x-newton-compatible-pkg',
      'x-deb',
      'x-rpm',
      'vnd.android.package-archive',
      'x-appimage',
      'x-bat',
      'x-executable',
    )
  )
    return 'Applications';

  if (mime === 'application/octet-stream' || mime === 'binary/octet-stream') return 'Other';

  if (mime.startsWith('application/')) return 'Applications';

  return 'Other';
}
