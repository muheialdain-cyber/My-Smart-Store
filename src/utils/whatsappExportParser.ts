const BIDI_MARKS_RE = /[\u200e\u200f\u202a-\u202e\ufeff]/g;
const LINE_REGEX =
  /^\[?(\d{1,4}[/.\-]\d{1,2}[/.\-]\d{2,4})[,،]?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s?[APMapmصم]+)?)\]?\s*(?:-|–)?\s*([^:]+?):\s*(.*)$/;
const SYSTEM_NOTICE_RE =
  /الرسائل والمكالمات مشفرة|Messages and calls are end-to-end encrypted|تغيير رمز الأمان|security code changed|أضاف|أنشأ المجموعة/i;

export interface ParsedExportMessage {
  sender: string;
  direction: 'in' | 'out';
  body: string;
  mediaType: string;
  mediaName: string;
  createdAt: string;
}

export interface ParsedExportResult {
  senders: Array<{ name: string; count: number }>;
  messages: ParsedExportMessage[];
}

function normalizeDateTime(dateRaw: string, timeRaw: string): string {
  const parts = String(dateRaw).split(/[/.\-]/).map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
  }
  let year: number, month: number, day: number;
  if (parts[0] > 1900) {
    [year, month, day] = parts;
  } else {
    [day, month, year] = parts;
    if (month > 12 && day <= 12) [day, month] = [month, day];
    if (year < 100) year += 2000;
  }
  const timeClean = String(timeRaw || '').trim();
  const isPm = /(?:pm|م)/i.test(timeClean);
  const isAm = /(?:am|ص)/i.test(timeClean);
  const tNums = timeClean.replace(/[^\d:]/g, '').split(':').map((n) => parseInt(n, 10));
  let hour = Number.isFinite(tNums[0]) ? tNums[0] : 0;
  const min = Number.isFinite(tNums[1]) ? tNums[1] : 0;
  const sec = Number.isFinite(tNums[2]) ? tNums[2] : 0;
  if (isPm && hour < 12) hour += 12;
  if (isAm && hour === 12) hour = 0;

  const pad = (n: number) => String(Math.max(0, n)).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(min)}:${pad(sec)}`;
}

export function parseWhatsAppExportText(rawText: string, ownerName = ''): ParsedExportResult {
  const cleaned = String(rawText || '').replace(BIDI_MARKS_RE, '');
  const lines = cleaned.split(/\r?\n/);
  const parsed: Array<{ sender: string; text: string; createdAt: string }> = [];
  let current: { sender: string; text: string; createdAt: string } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(BIDI_MARKS_RE, '');
    const m = line.match(LINE_REGEX);
    if (m) {
      if (current) parsed.push(current);
      current = {
        sender: m[3].trim(),
        text: m[4].trim(),
        createdAt: normalizeDateTime(m[1], m[2]),
      };
    } else if (current && line.trim()) {
      current.text += '\n' + line.trim();
    }
  }
  if (current) parsed.push(current);

  const sendersCount: Record<string, number> = {};
  const ownerLower = ownerName.trim().toLowerCase();
  const messages: ParsedExportMessage[] = [];

  for (const item of parsed) {
    if (!item.text || SYSTEM_NOTICE_RE.test(item.text)) continue;
    sendersCount[item.sender] = (sendersCount[item.sender] || 0) + 1;

    let mediaType = 'text';
    let mediaName = '';
    const attachMatch = item.text.match(/<(?:attached|مرفق):\s*([^>]+)>/i);
    if (attachMatch) {
      mediaName = attachMatch[1].trim();
      mediaType = /\.(jpg|jpeg|png|webp|gif)$/i.test(mediaName)
        ? 'image'
        : /\.(mp4|mov|avi)$/i.test(mediaName)
        ? 'video'
        : /\.(opus|ogg|mp3|m4a|wav|aac)$/i.test(mediaName)
        ? 'audio'
        : 'document';
    } else if (/image omitted|تم استبعاد الصور|<Media omitted>|تم استبعاد الوسائط/i.test(item.text)) {
      mediaType = 'image';
    } else if (/audio omitted|PTT-/i.test(item.text)) {
      mediaType = 'audio';
    } else if (/video omitted/i.test(item.text)) {
      mediaType = 'video';
    }

    messages.push({
      sender: item.sender,
      direction: ownerLower && item.sender.toLowerCase().includes(ownerLower) ? 'out' : 'in',
      body: item.text,
      mediaType,
      mediaName,
      createdAt: item.createdAt,
    });
  }

  return {
    senders: Object.entries(sendersCount)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count })),
    messages,
  };
}
