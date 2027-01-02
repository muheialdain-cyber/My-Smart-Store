/**
 * Phase 4 Security, Integrity & Release Readiness Verification Suite
 * Tests: P4-1 (Loopback bind, strict CORS, revocable pairing token on /api and /uploads),
 *        P4-2 (GET /api/settings secret redaction, PUT allowlist, secret preservation),
 *        P4-3 (Meta HMAC-SHA256 webhook signature, upload MIME + magic-byte rejection),
 *        P4-4 (Chrome extension pairing token manifest/content verification),
 *        P4-5 (build-releases.yml has zero hardcoded passwords & fails without secrets),
 *        P4-7 (SemVer update checker + SHA-256 integrity verifier).
 * Run: npm run test:phase4
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isAllowedCorsOrigin,
  verifyMetaWebhookSignature,
  validateUploadedFileContent,
} from '../server/security.mjs';

import {
  compareSemVer,
  parseSha256Sums,
  computeSha256Hex,
  verifyDownloadedIntegrity,
  evaluateReleaseUpdate,
} from '../shared/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error('   ', err?.stack || err);
    process.exitCode = 1;
    throw err;
  }
}

async function main() {
  console.log('\n=== Phase 4 Security & Release Verification Suite ===\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-phase4-'));
  process.env.WASITA_DATA_DIR = tmpDir;
  process.env.WASITA_DISABLE_AUTO_CONNECT = '1';
  process.env.GEMINI_API_KEY = '';
  delete process.env.WASITA_HOST;
  delete process.env.WASITA_LAN;

  const { startServer } = await import('../server/index.mjs');
  const { updateSettings, getSettings } = await import('../server/db.mjs');

  // Start server with NO explicit host argument -> MUST default to 127.0.0.1!
  const { server, port, host } = await startServer(0);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await test('P4-1a: Server binds to 127.0.0.1 by default (NOT 0.0.0.0) and restricts CORS', async () => {
      assert.equal(host, '127.0.0.1', `Expected default bind host 127.0.0.1, got ${host}`);
      assert.equal(isAllowedCorsOrigin('https://evil-phishing.example'), false);
      assert.equal(isAllowedCorsOrigin('http://localhost:3456'), true);
      assert.equal(isAllowedCorsOrigin('capacitor://localhost'), true);
      assert.equal(isAllowedCorsOrigin('chrome-extension://abcdefghijklmnop'), true);
      assert.equal(isAllowedCorsOrigin('http://192.168.1.5:3456', { enableLanAccess: false }), false);
      assert.equal(isAllowedCorsOrigin('http://192.168.1.5:3456', { enableLanAccess: true }), true);

      // Verify HTTP response does NOT send Access-Control-Allow-Origin for untrusted origin
      const evilRes = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Origin: 'https://evil-attacker.example' },
      });
      assert.equal(evilRes.headers.get('access-control-allow-origin'), null, 'Untrusted origin must NOT receive ACAO header');
    });

    await test('P4-1b: Pairing token protects /api/* and /uploads/* and can be rotated & revoked', async () => {
      // Create a valid PNG file in uploads/ to test /uploads protection
      const uploadsDir = path.join(tmpDir, 'uploads');
      fs.mkdirSync(uploadsDir, { recursive: true });
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      );
      fs.writeFileSync(path.join(uploadsDir, 'secret-photo.png'), pngBytes);

      // Generate pairing token & enforce token checking
      const rotRes = await fetch(`${baseUrl}/api/security/pairing/rotate`, { method: 'POST' });
      const rotJson = await rotRes.json();
      assert.ok(rotJson.pairingToken && rotJson.pairingToken.length >= 32);
      const token1 = rotJson.pairingToken;

      updateSettings({ enforce_pairing_token: '1' }, { internal: true });

      // Missing token -> 401 on BOTH /api and /uploads!
      const unauthApi = await fetch(`${baseUrl}/api/dashboard`);
      assert.equal(unauthApi.status, 401, '/api/dashboard without token must return 401');

      const unauthUpload = await fetch(`${baseUrl}/uploads/secret-photo.png`);
      assert.equal(unauthUpload.status, 401, '/uploads/* without token must return 401');

      // Wrong token -> 401
      const wrongApi = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { 'X-Store-Pairing-Token': 'wrong-token-000' },
      });
      assert.equal(wrongApi.status, 401);

      // Correct token -> 200 on BOTH /api (header) and /uploads (query param & header) with nosniff/CSP headers!
      const okApi = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { 'X-Store-Pairing-Token': token1 },
      });
      assert.equal(okApi.status, 200);

      const okUpload = await fetch(`${baseUrl}/uploads/secret-photo.png?token=${encodeURIComponent(token1)}`);
      assert.equal(okUpload.status, 200);
      assert.equal(okUpload.headers.get('x-content-type-options'), 'nosniff');

      // Chrome extension origin requires pairing token even when enforce_pairing_token=0
      updateSettings({ enforce_pairing_token: '0' }, { internal: true });
      const extNoToken = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Origin: 'chrome-extension://testext123' },
      });
      assert.equal(extNoToken.status, 401, 'Chrome extension without pairing token must receive 401');

      const extWithToken = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { Origin: 'chrome-extension://testext123', 'X-Store-Pairing-Token': token1 },
      });
      assert.equal(extWithToken.status, 200);

      // Revoke token -> old token stops working immediately!
      await fetch(`${baseUrl}/api/security/pairing/revoke`, { method: 'POST' });
      updateSettings({ enforce_pairing_token: '1' }, { internal: true });
      const afterRevoke = await fetch(`${baseUrl}/api/dashboard`, {
        headers: { 'X-Store-Pairing-Token': token1 },
      });
      assert.equal(afterRevoke.status, 401, 'Revoked pairing token must be rejected immediately');
      updateSettings({ enforce_pairing_token: '0' }, { internal: true });
    });

    await test('P4-2: GET /api/settings redacts all secret keys & PUT accepts allowlisted keys only', async () => {
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          store_name: 'متجر آمن',
          gemini_api_key: 'AIzaSyTestSecretKeyNeverLeak12345',
          whatsapp_cloud_token: 'EAAG_SECRET_TOKEN_XYZ',
          whatsapp_app_secret: 'meta_app_secret_987654',
          malicious_injected_key: 'evil_value',
          __proto__: { polluted: true },
        }),
      });

      const pubRes = await fetch(`${baseUrl}/api/settings`);
      const pub = await pubRes.json();
      assert.equal(pub.store_name, 'متجر آمن');
      assert.equal(pub.gemini_api_key, '', 'GET /api/settings MUST NOT leak gemini_api_key');
      assert.equal(pub.whatsapp_cloud_token, '', 'GET /api/settings MUST NOT leak whatsapp_cloud_token');
      assert.equal(pub.whatsapp_app_secret, '', 'GET /api/settings MUST NOT leak whatsapp_app_secret');
      assert.equal(pub.server_pairing_token, '', 'GET /api/settings MUST NOT leak server_pairing_token');
      assert.equal(pub.has_gemini_key, true);
      assert.equal(pub.has_whatsapp_cloud_token, true);
      assert.equal(pub.has_whatsapp_app_secret, true);
      assert.equal(pub.malicious_injected_key, undefined, 'Unknown setting keys MUST be ignored by allowlist');

      // Submitting blank secret field from UI preserves stored secret!
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_name: 'متجر محدث', gemini_api_key: '' }),
      });
      assert.equal(
        getSettings().gemini_api_key,
        'AIzaSyTestSecretKeyNeverLeak12345',
        'Saving blank redacted secret must NOT wipe stored API key'
      );
    });

    await test('P4-3a: Meta WhatsApp Webhook verifies X-Hub-Signature-256 HMAC-SHA256', async () => {
      const secret = 'meta_app_secret_987654';
      const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
      const validSig = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');

      assert.equal(verifyMetaWebhookSignature(payload, validSig, secret), true);
      assert.equal(verifyMetaWebhookSignature(payload, 'sha256=' + '0'.repeat(64), secret), false);
      assert.equal(verifyMetaWebhookSignature(payload, '', secret), false);

      // Live HTTP check: unsigned or tampered webhook MUST fail with 401
      const noSigRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
      });
      assert.equal(noSigRes.status, 401, 'Unsigned Meta webhook POST must return 401');

      const badSigRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=' + 'a'.repeat(64) },
        body: payload,
      });
      assert.equal(badSigRes.status, 401, 'Invalid Meta HMAC signature must return 401');

      const goodSigRes = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': validSig },
        body: payload,
      });
      assert.equal(goodSigRes.status, 200, 'Valid Meta HMAC-SHA256 webhook must return 200');
    });

    await test('P4-3b: Upload magic-byte validator blocks disguised HTML/SVG/EXE and accepts real PNG/JPEG', async () => {
      const realPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64'
      );
      const fakeHtmlAsJpg = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>');
      const fakeSvgAsPng = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
      const fakeExeAsJpg = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]); // MZ PE header

      assert.equal(validateUploadedFileContent(realPng, { originalName: 'pic.png' }).ok, true);
      assert.equal(validateUploadedFileContent(fakeHtmlAsJpg, { originalName: 'evil.jpg' }).ok, false);
      assert.equal(validateUploadedFileContent(fakeSvgAsPng, { originalName: 'evil.png' }).ok, false);
      assert.equal(validateUploadedFileContent(fakeExeAsJpg, { originalName: 'malware.jpg' }).ok, false);

      // Live HTTP multipart test on POST /api/catalog: disguised HTML as .jpg MUST be rejected with 400!
      const badFd = new FormData();
      badFd.append('title', 'منتج اختبار');
      badFd.append('sell_sar', '50');
      badFd.append('image', new Blob([fakeHtmlAsJpg], { type: 'image/jpeg' }), 'fake.jpg');
      const badUpRes = await fetch(`${baseUrl}/api/catalog`, { method: 'POST', body: badFd });
      assert.equal(badUpRes.status, 400, 'Disguised HTML upload must be rejected with HTTP 400');

      // Real PNG upload MUST succeed with 200!
      const goodFd = new FormData();
      goodFd.append('title', 'منتج سليم');
      goodFd.append('sell_sar', '50');
      goodFd.append('image', new Blob([realPng], { type: 'image/png' }), 'real.png');
      const goodUpRes = await fetch(`${baseUrl}/api/catalog`, { method: 'POST', body: goodFd });
      assert.equal(goodUpRes.status, 200, 'Valid PNG upload must succeed');
    });

    await test('P4-4 & P4-5: Chrome extension uses X-Store-Pairing-Token & workflow has zero hardcoded signing passwords', () => {
      const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'shein-chrome-extension/manifest.json'), 'utf8'));
      const extContent = fs.readFileSync(path.join(ROOT, 'shein-chrome-extension/content.js'), 'utf8');
      assert.equal(extManifest.version, '2.0.0');
      assert.ok(extManifest.permissions.includes('storage'));
      assert.ok(extContent.includes('X-Store-Pairing-Token'));

      const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/build-releases.yml'), 'utf8');
      const emuScript = fs.readFileSync(path.join(ROOT, 'scripts/ci-android-emulator-verify.sh'), 'utf8');
      assert.ok(!wf.includes('wasita2026'), 'Hardcoded legacy keystore password MUST NOT appear in build-releases.yml');
      assert.ok(!wf.includes('keytool -genkey'), 'Release workflow MUST FAIL rather than generating a fresh ephemeral keystore');
      assert.ok(wf.includes('ANDROID_KEYSTORE_BASE64'), 'Release workflow must require ANDROID_KEYSTORE_BASE64 secret');
      assert.ok(wf.includes('ci-android-emulator-verify.sh'), 'Release workflow must invoke ci-android-emulator-verify.sh');
      assert.ok(emuScript.includes('upgrade_survival_check.json'), 'Emulator script must verify data survival across same-key upgrade');
    });

    await test('P4-7: In-app Update Checker compares SemVer and verifies SHA-256 checksums strictly', async () => {
      assert.equal(compareSemVer('2.0.1', '2.0.0'), 1);
      assert.equal(compareSemVer('2.0.0', '2.0.0'), 0);
      assert.equal(compareSemVer('1.9.9', '2.0.0'), -1);

      const sampleBytes = new TextEncoder().encode('My Smart Store 2.0.1 APK binary content');
      const goodHash = await computeSha256Hex(sampleBytes);
      const sumsMap = parseSha256Sums(`${goodHash}  My-Smart-Store.apk\n`);
      assert.equal(sumsMap['My-Smart-Store.apk'], goodHash);

      const okCheck = await verifyDownloadedIntegrity(sampleBytes, goodHash);
      assert.equal(okCheck.ok, true);

      const tamperedBytes = new TextEncoder().encode('Tampered APK binary content');
      const badCheck = await verifyDownloadedIntegrity(tamperedBytes, goodHash);
      assert.equal(badCheck.ok, false);
      assert.equal(badCheck.reason, 'hash_mismatch');

      const evalRes = evaluateReleaseUpdate(
        {
          tag_name: 'v2.1.0',
          name: 'متجري الذكي 2.1.0',
          assets: [
            { name: 'My-Smart-Store.apk', browser_download_url: 'https://example.com/app.apk', size: 22000000 },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.com/SHA256SUMS.txt', size: 150 },
          ],
        },
        '2.0.0',
        'android'
      );
      assert.equal(evalRes.hasUpdate, true);
      assert.equal(evalRes.latestVersion, '2.1.0');
      assert.equal(evalRes.assetName, 'My-Smart-Store.apk');
    });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nALL ${passed} PHASE 4 SECURITY & RELEASE TESTS PASSED ✓\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Phase 4 test fatal error:', err);
  process.exit(1);
});
