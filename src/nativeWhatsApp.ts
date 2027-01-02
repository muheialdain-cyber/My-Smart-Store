// @ts-ignore - qrcode ships JS without bundled .d.ts
import QRCode from 'qrcode';
import { WhatsAppStatus } from './types';

const DEFAULT_ENGINE_URL = 'http://127.0.0.1:18457';

interface NativeWhatsAppBridge {
  ensureEngineRunning(): Promise<{ engineUrl: string; engineToken?: string; ready: boolean; error?: string }>;
  checkBatteryOptimization?(): Promise<{ ignoring: boolean }>;
  requestIgnoreBatteryOptimization?(): Promise<{ opened: boolean }>;
  openWhatsAppApp(): Promise<{ opened: boolean }>;
}

export interface IncomingNativeMessage {
  seq?: number;
  eventType?: 'message' | 'history' | 'revoke' | 'edit' | 'receipt';
  msgId?: string;
  targetMsgId?: string;
  receiptStatus?: 'delivered' | 'read' | 'failed' | string;
  direction?: 'in' | 'out';
  isOwnerManual?: boolean;
  name: string;
  phone: string;
  jid?: string;
  body: string;
  mediaUrl?: string;
  mediaType?: string;
  mediaName?: string;
  mediaMime?: string;
  isHistory?: boolean;
  bgReplied?: boolean;
  needsHuman?: boolean;
  source: 'whatsmeow';
  timestamp: number;
}

const LAST_SEQ_KEY = 'mss_native_last_seq_v2';
let cachedEngineUrl = DEFAULT_ENGINE_URL;
let cachedEngineToken = '';
let cachedEngineReady = false;
let lastInboxSeq = (() => {
  try {
    return Number(localStorage.getItem(LAST_SEQ_KEY) || 0) || 0;
  } catch {
    return 0;
  }
})();

function saveLastInboxSeq(seq: number) {
  lastInboxSeq = seq;
  try {
    localStorage.setItem(LAST_SEQ_KEY, String(seq));
  } catch {
    // ignore
  }
}

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as any).Capacitor;
  if (!cap) return false;
  try {
    return Boolean(cap.isNativePlatform?.() || cap.Plugins?.NativeWhatsApp);
  } catch {
    return false;
  }
}

function getPlugin(): NativeWhatsAppBridge | null {
  if (typeof window === 'undefined') return null;
  return ((window as any).Capacitor?.Plugins?.NativeWhatsApp as NativeWhatsAppBridge) || null;
}

function engineHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { ...(extra || {}) };
  if (cachedEngineToken) {
    h.Authorization = `Bearer ${cachedEngineToken}`;
  }
  return h;
}

export function resolveNativeMediaUrl(rawUrl?: string): string {
  const u = String(rawUrl || '').trim();
  if (!u) return '';
  if (!/\/wa\/media\//.test(u)) return u;
  const baseNoQuery = u.split('?')[0];
  const filePart = baseNoQuery.split('/wa/media/')[1] || '';
  if (!filePart) return u;
  const rebuilt = `${cachedEngineUrl}/wa/media/${filePart}`;
  return cachedEngineToken ? `${rebuilt}?token=${encodeURIComponent(cachedEngineToken)}` : rebuilt;
}

export async function ensureNativeEngine(): Promise<{ url: string; token: string; ready: boolean; error: string }> {
  const plugin = getPlugin();
  let error = '';
  if (plugin?.ensureEngineRunning) {
    try {
      const res = await plugin.ensureEngineRunning();
      if (res?.engineUrl) cachedEngineUrl = res.engineUrl;
      if (res?.engineToken) cachedEngineToken = res.engineToken;
      if (res?.ready) cachedEngineReady = true;
      if (res?.error) error = res.error;
    } catch (e: any) {
      error = e?.message || '';
    }
  }

  try {
    const resp = await fetch(`${cachedEngineUrl}/wa/health`);
    if (resp.ok) {
      cachedEngineReady = true;
      return { url: cachedEngineUrl, token: cachedEngineToken, ready: true, error: '' };
    }
  } catch {
    // ignore
  }
  return { url: cachedEngineUrl, token: cachedEngineToken, ready: cachedEngineReady, error };
}

export async function checkNativeBatteryOptimization(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.checkBatteryOptimization) return true;
  try {
    const res = await plugin.checkBatteryOptimization();
    return Boolean(res?.ignoring);
  } catch {
    return true;
  }
}

export async function requestNativeIgnoreBatteryOptimization(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.requestIgnoreBatteryOptimization) return false;
  try {
    const res = await plugin.requestIgnoreBatteryOptimization();
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openInstalledWhatsApp(): Promise<boolean> {
  const plugin = getPlugin();
  if (plugin?.openWhatsAppApp) {
    try {
      const res = await plugin.openWhatsAppApp();
      if (res?.opened) return true;
    } catch {
      // fall through
    }
  }
  try {
    window.location.href = 'https://wa.me/';
    return true;
  } catch {
    return false;
  }
}

async function normalizeEngineStatus(raw: any, botMode: WhatsAppStatus['botMode']): Promise<WhatsAppStatus> {
  let qrDataUrl = '';
  if (raw?.qrString) {
    try {
      qrDataUrl = await QRCode.toDataURL(raw.qrString, { width: 320, margin: 2 });
    } catch {
      qrDataUrl = '';
    }
  }
  return {
    provider: 'baileys',
    status: raw?.status || 'disconnected',
    statusLabelAr: raw?.statusLabelAr || '',
    hasSession: Boolean(raw?.hasSession),
    qrDataUrl,
    pairingCode: raw?.pairingCode || '',
    phoneInfo: raw?.phoneInfo || null,
    lastError: raw?.lastError || '',
    botMode,
    engineReady: true,
    engineName: raw?.engine || 'whatsmeow-native',
  };
}

export async function fetchNativeWhatsAppStatus(botMode: WhatsAppStatus['botMode']): Promise<WhatsAppStatus> {
  const eng = await ensureNativeEngine();
  if (!eng.ready) {
    return {
      provider: 'baileys',
      status: 'disconnected',
      hasSession: false,
      qrDataUrl: '',
      pairingCode: '',
      phoneInfo: null,
      lastError: eng.error || '',
      botMode,
      engineReady: false,
    };
  }
  try {
    const res = await fetch(`${eng.url}/wa/status`, {
      headers: engineHeaders(),
    });
    const data = await res.json();
    return await normalizeEngineStatus(data, botMode);
  } catch (err: any) {
    return {
      provider: 'baileys',
      status: 'disconnected',
      hasSession: false,
      qrDataUrl: '',
      pairingCode: '',
      phoneInfo: null,
      lastError: err?.message || '',
      botMode,
      engineReady: false,
    };
  }
}

export async function requestNativeReconnect(botMode: WhatsAppStatus['botMode']): Promise<WhatsAppStatus> {
  const eng = await ensureNativeEngine();
  if (!eng.ready) {
    throw new Error(eng.error ? `تعذر تشغيل محرك واتساب: ${eng.error}` : 'محرك واتساب قيد التشغيل، حاول بعد لحظات.');
  }
  const res = await fetch(`${eng.url}/wa/reconnect`, {
    method: 'POST',
    headers: engineHeaders({ 'Content-Type': 'application/json' }),
    body: '{}',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'تعذر إعادة الاتصال بالجلسة المحفوظة');
  }
  return await normalizeEngineStatus(data, botMode);
}

export async function requestNativePairingCode(
  phone: string,
  botMode: WhatsAppStatus['botMode'],
  replaceSession = false
): Promise<WhatsAppStatus> {
  const eng = await ensureNativeEngine();
  if (!eng.ready) {
    throw new Error(
      eng.error
        ? `تعذر تشغيل محرك الربط على الهاتف: ${eng.error}`
        : 'محرك الربط قيد التهيئة، يرجى المحاولة بعد ثوانٍ.'
    );
  }
  const res = await fetch(`${eng.url}/wa/pairing-code`, {
    method: 'POST',
    headers: engineHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ phone, replaceSession }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'تعذر إصدار كود الربط من خوادم واتساب');
    err.statusCode = res.status;
    throw err;
  }
  return await normalizeEngineStatus(data, botMode);
}

export async function requestNativeQrConnect(
  botMode: WhatsAppStatus['botMode'],
  replaceSession = false
): Promise<WhatsAppStatus> {
  const eng = await ensureNativeEngine();
  if (!eng.ready) {
    throw new Error('محرك الربط قيد التهيئة، حاول مجدداً بعد لحظات.');
  }
  const res = await fetch(`${eng.url}/wa/connect`, {
    method: 'POST',
    headers: engineHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ replaceSession }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: any = new Error(data.error || 'تعذر توليد رمز الربط');
    err.statusCode = res.status;
    throw err;
  }
  return await normalizeEngineStatus(data, botMode);
}

export async function disconnectNativeWhatsApp(
  clearAuth: boolean,
  botMode: WhatsAppStatus['botMode']
): Promise<WhatsAppStatus> {
  const eng = await ensureNativeEngine();
  if (!eng.ready) {
    return {
      provider: 'baileys',
      status: 'disconnected',
      hasSession: false,
      qrDataUrl: '',
      pairingCode: '',
      phoneInfo: null,
      lastError: '',
      botMode,
      engineReady: false,
    };
  }
  const res = await fetch(`${eng.url}/wa/disconnect`, {
    method: 'POST',
    headers: engineHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ clearAuth }),
  });
  const data = await res.json().catch(() => ({}));
  return await normalizeEngineStatus(data, botMode);
}

export async function ackNativeInbox(ackedSeq: number): Promise<void> {
  if (!ackedSeq || ackedSeq <= 0) return;
  saveLastInboxSeq(ackedSeq);
  try {
    const res = await fetch(`${cachedEngineUrl}/wa/inbox/ack`, {
      method: 'POST',
      headers: engineHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ackedSeq }),
    });
    if (res.ok) {
      saveLastInboxSeq(ackedSeq);
    }
  } catch {
    // will retry on next poll
  }
}

export async function sendNativeWhatsAppMessage(opts: {
  phone?: string;
  jid?: string;
  contactName?: string;
  text: string;
  imageBase64?: string;
  imageMime?: string;
}): Promise<{ delivered: boolean; channel: string; error?: string; msgId?: string }> {
  if (!isNativeAndroid()) {
    return { delivered: false, channel: 'web', error: 'الإرسال المباشر يعمل عبر تطبيق الأندرويد أو الخادم' };
  }

  const eng = await ensureNativeEngine();
  if (eng.ready) {
    try {
      const res = await fetch(`${eng.url}/wa/send`, {
        method: 'POST',
        headers: engineHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          phone: opts.phone || '',
          jid: opts.jid || '',
          text: opts.text,
          imageBase64: opts.imageBase64 || '',
          imageMime: opts.imageMime || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.delivered) {
        return { delivered: true, channel: 'whatsmeow', msgId: data?.id || '' };
      }
      return {
        delivered: false,
        channel: 'whatsmeow',
        error: data?.error || 'واتساب غير متصل حالياً على الهاتف',
      };
    } catch (err: any) {
      return {
        delivered: false,
        channel: 'whatsmeow',
        error: err?.message || 'تعذر الاتصال بمحرك واتساب المحلي',
      };
    }
  }

  return {
    delivered: false,
    channel: 'offline',
    error: eng.error || 'محرك واتساب غير متصل حالياً',
  };
}

export function startNativeIncomingBridge(onMessage: (msg: IncomingNativeMessage) => Promise<void> | void): () => void {
  if (!isNativeAndroid()) return () => {};

  let stopped = false;
  let polling = false;

  async function tick() {
    if (stopped || polling) return;
    polling = true;
    try {
      await ensureNativeEngine();
      for (let page = 0; page < 10 && !stopped; page++) {
        try {
          // If localStorage was cleared, omit `since` on first call when lastInboxSeq===0 so engine resumes from its SQLite ackedSeq!
          const sinceParam = lastInboxSeq > 0 ? `since=${lastInboxSeq}&` : '';
          const res = await fetch(`${cachedEngineUrl}/wa/inbox?${sinceParam}limit=200`, {
            headers: engineHeaders(),
          });
          if (!res.ok) break;
          const data = await res.json();
          if (typeof data?.maxSeq === 'number' && lastInboxSeq > data.maxSeq) {
            saveLastInboxSeq(Number(data?.ackedSeq || 0));
            continue;
          }
          const list = data?.messages || [];
          if (list.length === 0) break;
          let highestProcessedSeq = lastInboxSeq;
          for (const m of list) {
            const resolvedMedia = m.mediaUrl ? resolveNativeMediaUrl(m.mediaUrl) : '';
            await onMessage({
              seq: m.seq,
              eventType: m.eventType || 'message',
              msgId: m.msgId || '',
              targetMsgId: m.targetMsgId || '',
              receiptStatus: m.receiptStatus || '',
              direction: m.direction || 'in',
              isOwnerManual: Boolean(m.isOwnerManual),
              name: m.name || m.phone || 'زبونة',
              phone: m.phone || '',
              jid: m.jid || '',
              body: m.body || (resolvedMedia ? '[صورة منتج]' : ''),
              mediaUrl: resolvedMedia,
              mediaType: m.mediaType || 'text',
              mediaName: m.mediaName || '',
              mediaMime: m.mediaMime || '',
              isHistory: Boolean(m.isHistory),
              source: 'whatsmeow',
              timestamp: m.timestamp || Date.now(),
            });
            if (typeof m.seq === 'number' && m.seq > highestProcessedSeq) {
              highestProcessedSeq = m.seq;
            }
          }
          if (highestProcessedSeq > lastInboxSeq) {
            await ackNativeInbox(highestProcessedSeq);
          }
          if (!data?.hasMore) break;
        } catch {
          break;
        }
      }
    } finally {
      polling = false;
    }
  }

  ensureNativeEngine().then(() => tick()).catch(() => {});
  const timer = window.setInterval(tick, 3000);

  return () => {
    stopped = true;
    window.clearInterval(timer);
  };
}

export function getNativeEngineUrl(): string {
  return cachedEngineUrl;
}

export async function fetchNativeMediaAsBase64(mediaUrl: string): Promise<{
  filename: string;
  mime: string;
  size: number;
  base64: string;
} | null> {
  if (!mediaUrl) return null;
  try {
    await ensureNativeEngine();
    const urlNoQuery = mediaUrl.split('?')[0];
    const match = urlNoQuery.match(/\/wa\/media\/([^/]+)$/);
    const filename = match ? decodeURIComponent(match[1]) : urlNoQuery.split('/').pop() || '';
    if (!filename) return null;
    const authedUrl = resolveNativeMediaUrl(mediaUrl);
    const res = await fetch(authedUrl, { headers: engineHeaders() });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.size > 8 * 1024 * 1024) return null;
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const s = String(reader.result || '');
        const idx = s.indexOf(';base64,');
        resolve(idx >= 0 ? s.slice(idx + 8) : s);
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return {
      filename,
      mime: blob.type || 'application/octet-stream',
      size: blob.size,
      base64,
    };
  } catch {
    return null;
  }
}

export async function restoreNativeMediaFile(filename: string, base64: string): Promise<string | null> {
  try {
    const eng = await ensureNativeEngine();
    const baseUrl = eng.url || cachedEngineUrl;
    const res = await fetch(`${baseUrl}/wa/media-restore`, {
      method: 'POST',
      headers: engineHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ filename, base64 }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.mediaUrl ? resolveNativeMediaUrl(data.mediaUrl) : null;
  } catch {
    return null;
  }
}

export async function syncNativeAutoReplyConfig(cfg: {
  botMode: 'auto' | 'approve' | 'manual';
  storeName: string;
  greeting: string;
  mutedJids: string[];
  supplierPhones: string[];
}): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const eng = await ensureNativeEngine();
    if (!eng.ready) return false;
    const res = await fetch(`${eng.url}/wa/auto-reply-config`, {
      method: 'POST',
      headers: engineHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(cfg),
    });
    return res.ok;
  } catch {
    return false;
  }
}

