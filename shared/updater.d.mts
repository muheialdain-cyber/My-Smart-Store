export const CURRENT_APP_VERSION: string;
export const GITHUB_RELEASES_LATEST_URL: string;

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  tagName?: string;
  releaseTitle?: string;
  releaseNotes?: string;
  htmlUrl?: string;
  publishedAt?: string;
  assetName?: string;
  assetDownloadUrl?: string;
  assetSize?: number;
  checksumUrl?: string;
}

export function parseSemVer(versionStr?: string): [number, number, number];
export function compareSemVer(a: string, b: string): number;
export function parseSha256Sums(text?: string): Record<string, string>;
export function computeSha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string>;
export function verifyDownloadedIntegrity(
  bytes: ArrayBuffer | Uint8Array,
  expectedSha256Hex: string
): Promise<{ ok: boolean; actual: string; expected: string; reason: string }>;
export function evaluateReleaseUpdate(
  releaseJson: any,
  currentVersion?: string,
  platform?: 'android' | 'windows'
): UpdateCheckResult;
