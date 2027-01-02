/**
 * Phase 4 Security Module (P4-1, P4-2, P4-3):
 * - Loopback detection, CORS origin allowlist, constant-time pairing token checks
 * - Meta WhatsApp Cloud API X-Hub-Signature-256 HMAC-SHA256 verification
 * - Strict uploaded file MIME + magic-byte validation (blocks disguised HTML/SVG/JS/EXE/ELF)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function isLoopbackAddress(addr = '') {
  const ip = String(addr || '').trim();
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost';
}

export function generatePairingToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function safeTokenEqual(a = '', b = '') {
  const s1 = String(a || '');
  const s2 = String(b || '');
  if (!s1 || !s2) return false;
  const b1 = Buffer.from(s1, 'utf8');
  const b2 = Buffer.from(s2, 'utf8');
  if (b1.length !== b2.length) return false;
  return crypto.timingSafeEqual(b1, b2);
}

/**
 * Check if an HTTP Origin header is allowed by our strict CORS policy.
 */
export function isAllowedCorsOrigin(origin, { enableLanAccess = false } = {}) {
  if (!origin) return true; // same-origin, curl, Electron main, or native mobile fetch
  const o = String(origin).trim().toLowerCase();
  if (
    o === 'capacitor://localhost' ||
    o === 'ionic://localhost' ||
    o === 'https://localhost' ||
    o === 'http://localhost' ||
    o === 'file://' ||
    o === 'null'
  ) {
    return true;
  }
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) {
    return true;
  }
  if (o.startsWith('chrome-extension://') || o.startsWith('moz-extension://')) {
    return true;
  }
  // Allow private LAN origins ONLY when LAN access is explicitly enabled
  if (
    enableLanAccess &&
    /^https?:\/\/(192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$/.test(
      o
    )
  ) {
    return true;
  }
  return false;
}

/**
 * P4-3: Verify Meta WhatsApp Cloud API X-Hub-Signature-256 header using HMAC-SHA256 & timingSafeEqual.
 */
export function verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret) {
  const secret = String(appSecret || '').trim();
  const sig = String(signatureHeader || '').trim();
  if (!secret || !sig || !sig.startsWith('sha256=')) {
    return false;
  }
  const providedHex = sig.slice('sha256='.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
  const expectedHex = crypto.createHmac('sha256', secret).update(buf).digest('hex');
  return safeTokenEqual(providedHex, expectedHex);
}

const FORBIDDEN_EXTENSIONS = new Set([
  '.html', '.htm', '.xhtml', '.svg', '.xml', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx',
  '.exe', '.dll', '.bat', '.cmd', '.ps1', '.sh', '.bash', '.msi', '.com', '.scr', '.vbs',
  '.php', '.py', '.rb', '.jar', '.apk', '.so', '.elf',
]);

/**
 * P4-3: Validate uploaded file content via real magic bytes & reject disguised active/executable payloads.
 * @param {Buffer|string} bufferOrFilePath
 * @param {{ originalName?: string, mimeType?: string, allowTextExport?: boolean, allowJsonBackup?: boolean }} opts
 */
export function validateUploadedFileContent(bufferOrFilePath, opts = {}) {
  const originalName = String(opts.originalName || '');
  const mimeType = String(opts.mimeType || '').toLowerCase();
  const ext = path.extname(originalName).toLowerCase();

  if (ext && FORBIDDEN_EXTENSIONS.has(ext)) {
    return { ok: false, error: `نوع الملف غير مسموح به لأسباب أمنية (${ext})` };
  }

  let buf;
  try {
    if (Buffer.isBuffer(bufferOrFilePath)) {
      buf = bufferOrFilePath.subarray(0, 4096);
    } else {
      const fd = fs.openSync(bufferOrFilePath, 'r');
      try {
        const tmp = Buffer.alloc(4096);
        const bytesRead = fs.readSync(fd, tmp, 0, 4096, 0);
        buf = tmp.subarray(0, bytesRead);
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch {
    return { ok: false, error: 'تعذر قراءة الملف المرفوع للتحقق من سلامته' };
  }

  if (!buf || buf.length < 2) {
    return { ok: false, error: 'الملف المرفوع فارغ أو غير صالح' };
  }

  // Always block executable binaries (PE/EXE "MZ", ELF, Mach-O, shell shebang)
  if (
    (buf[0] === 0x4d && buf[1] === 0x5a) || // MZ (Windows PE/EXE/DLL)
    (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) || // ELF
    (buf[0] === 0x23 && buf[1] === 0x21) // #! script
  ) {
    return { ok: false, error: 'تم رفض الملف: لا يُسمح برفع ملفات تنفيذية أو برمجية' };
  }

  // Detect real binary media/document signatures via magic bytes
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  const isGif =
    buf.length >= 6 &&
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61;
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
  const isMp3 =
    (buf.length >= 3 && buf.subarray(0, 3).toString('ascii') === 'ID3') ||
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0);
  const isOgg = buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS';
  const isMp4 = buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
  const isWav =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE';

  if (isJpeg) return { ok: true, detectedType: 'image/jpeg' };
  if (isPng) return { ok: true, detectedType: 'image/png' };
  if (isGif) return { ok: true, detectedType: 'image/gif' };
  if (isWebp) return { ok: true, detectedType: 'image/webp' };
  if (isPdf) return { ok: true, detectedType: 'application/pdf' };
  if (isMp4) return { ok: true, detectedType: 'video/mp4' };
  if (isOgg) return { ok: true, detectedType: 'audio/ogg' };
  if (isWav) return { ok: true, detectedType: 'audio/wav' };
  if (isMp3) return { ok: true, detectedType: 'audio/mpeg' };
  if (isZip) return { ok: true, detectedType: 'application/zip' };

  // Inspect textual content for HTML/SVG/Script smuggling before allowing text/JSON exports
  const headText = buf.toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<svg') ||
    headText.startsWith('<?xml') ||
    headText.includes('<script')
  ) {
    return { ok: false, error: 'تم رفض الملف: محتوى HTML أو SVG أو Script غير مسموح به' };
  }

  if (opts.allowJsonBackup && (ext === '.json' || mimeType.includes('json') || headText.startsWith('{'))) {
    return { ok: true, detectedType: 'application/json' };
  }

  if (opts.allowTextExport && (ext === '.txt' || ext === '.csv' || mimeType.startsWith('text/plain'))) {
    // Reject binary null bytes inside claimed plain text
    if (!buf.includes(0x00)) {
      return { ok: true, detectedType: 'text/plain' };
    }
  }

  return {
    ok: false,
    error: 'نوع الملف غير مدعوم أو لا يطابق محتواه الحقيقي (يُسمح فقط بالصور والصوت والفيديو وملفات PDF)',
  };
}
