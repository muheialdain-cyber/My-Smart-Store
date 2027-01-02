/**
 * P2-13: Local timezone formatting for both old UTC timestamps (e.g. ISO "...Z" or SQLite UTC)
 * and new local timestamps ("YYYY-MM-DD HH:MM:SS").
 */
export function parseStoreDate(raw?: string | number | null): Date | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    const d = new Date(raw < 1e12 ? raw * 1000 : raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const str = String(raw).trim();
  if (!str) return null;

  // ISO 8601 with explicit timezone (e.g., 2026-12-30T10:15:00.000Z or +03:00) -> browser converts to local time!
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str)) {
    const hasTz = /[zZ]|[+-]\d{2}:?\d{2}$/.test(str);
    const d = new Date(hasTz ? str : `${str}Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Standard "YYYY-MM-DD HH:MM:SS" saved in local time
  const m = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] || 0),
      Number(m[5] || 0),
      Number(m[6] || 0)
    );
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const fallback = new Date(str);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

export function formatLocalDateTimeDisplay(raw?: string | number | null): string {
  const d = parseStoreDate(raw);
  if (!d) return String(raw || '');
  try {
    return d.toLocaleString('ar-YE', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}

export function formatLocalDateOnly(raw?: string | number | null): string {
  const d = parseStoreDate(raw);
  if (!d) return String(raw || '');
  try {
    return d.toLocaleDateString('ar-YE', { year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
}

export function formatLastUpdatedClock(tsMs?: number): string {
  if (!tsMs || tsMs <= 0) return '—';
  const d = new Date(tsMs);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return d.toLocaleTimeString('ar-YE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
}
