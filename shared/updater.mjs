/**
 * Phase 4 In-App Update Checker & SHA-256 Integrity Verifier (P4-7).
 * Shared cleanly between browser/Android WebView and Node tests.
 */

export const CURRENT_APP_VERSION = '2.0.0';
export const GITHUB_RELEASES_LATEST_URL =
  'https://api.github.com/repos/muheialdain-cyber/My-Smart-Store/releases/latest';

export function parseSemVer(versionStr = '') {
  const clean = String(versionStr || '').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((p) => parseInt(p, 10));
  if (parts.length === 0 || parts.some((n) => Number.isNaN(n))) return [0, 0, 0];
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

/**
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemVer(a, b) {
  const va = parseSemVer(a);
  const vb = parseSemVer(b);
  for (let i = 0; i < 3; i++) {
    if (va[i] > vb[i]) return 1;
    if (va[i] < vb[i]) return -1;
  }
  return 0;
}

/**
 * Parse SHA256SUMS.txt into a map of filename -> lowercase 64-hex sha256 digest.
 */
export function parseSha256Sums(text = '') {
  const map = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = line.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
    if (m) {
      const hash = m[1].toLowerCase();
      const fileName = m[2].trim().replace(/^.*[\\/]/, '');
      map[fileName] = hash;
    }
  }
  return map;
}

/**
 * Compute SHA-256 hex digest of an ArrayBuffer / Uint8Array using standard Web Crypto API (works in Browser, Android WebView, and Node 22+).
 */
export async function computeSha256Hex(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('ميزة التحقق من بصمة الملف (SHA-256) غير متاحة في هذا المتصفح');
  }
  const digest = await subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Verify that downloaded file bytes match the expected SHA-256 hash from SHA256SUMS.txt.
 */
export async function verifyDownloadedIntegrity(bytes, expectedSha256Hex) {
  const expected = String(expectedSha256Hex || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return { ok: false, actual: '', expected, reason: 'missing_expected_hash' };
  }
  const actual = await computeSha256Hex(bytes);
  return {
    ok: actual === expected,
    actual,
    expected,
    reason: actual === expected ? 'verified' : 'hash_mismatch',
  };
}

/**
 * Parse a GitHub Releases API JSON payload and determine if an update is available.
 */
export function evaluateReleaseUpdate(releaseJson, currentVersion = CURRENT_APP_VERSION, platform = 'android') {
  if (!releaseJson || typeof releaseJson !== 'object' || !releaseJson.tag_name) {
    return { hasUpdate: false, currentVersion, latestVersion: currentVersion };
  }
  const latestVersion = String(releaseJson.tag_name).replace(/^v/i, '');
  const hasUpdate = compareSemVer(latestVersion, currentVersion) > 0;
  const assets = Array.isArray(releaseJson.assets) ? releaseJson.assets : [];

  const targetAssetName = platform === 'windows' ? 'My-Smart-Store-Windows.exe' : 'My-Smart-Store.apk';
  const targetAsset =
    assets.find((a) => a.name === targetAssetName) ||
    assets.find((a) => (platform === 'windows' ? /\.exe$/i.test(a.name || '') : /\.apk$/i.test(a.name || '')));
  const checksumAsset = assets.find((a) => /sha256sums\.txt/i.test(a.name || ''));

  return {
    hasUpdate,
    currentVersion,
    latestVersion,
    tagName: releaseJson.tag_name,
    releaseTitle: releaseJson.name || `الإصدار ${latestVersion}`,
    releaseNotes: releaseJson.body || '',
    htmlUrl: releaseJson.html_url || '',
    publishedAt: releaseJson.published_at || '',
    assetName: targetAsset?.name || targetAssetName,
    assetDownloadUrl: targetAsset?.browser_download_url || '',
    assetSize: Number(targetAsset?.size || 0),
    checksumUrl: checksumAsset?.browser_download_url || '',
  };
}
