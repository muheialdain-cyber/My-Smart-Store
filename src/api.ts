import { handleDemoRequest } from './demoStore';

const SERVER_URL_KEY = 'mss_server_url';
const PAIRING_TOKEN_KEY = 'mss_server_pairing_token';

// P1-D8: Computed purely from runtime platform (Capacitor native or static GitHub Pages without a server URL).
// NEVER flips permanently to true when a live backend server experiences a transient network disconnect!
export let isStaticPreviewMode = false;
export let lastServerConnectionOffline = false;

export function getServerUrl(): string {
  try {
    return (localStorage.getItem(SERVER_URL_KEY) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setServerUrl(url: string) {
  const clean = (url || '').trim().replace(/\/+$/, '');
  try {
    if (clean) localStorage.setItem(SERVER_URL_KEY, clean);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    // ignore
  }
  isStaticPreviewMode = isPureLocalRuntime();
}

export function getServerPairingToken(): string {
  try {
    return (localStorage.getItem(PAIRING_TOKEN_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setServerPairingToken(token: string) {
  const clean = (token || '').trim();
  try {
    if (clean) localStorage.setItem(PAIRING_TOKEN_KEY, clean);
    else localStorage.removeItem(PAIRING_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function isPureLocalRuntime(): boolean {
  if (getServerUrl()) return false;
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol || '';
  const host = window.location?.hostname || '';
  const isCap = Boolean((window as any).Capacitor?.isNativePlatform?.());
  // Capacitor Android WebView uses https://localhost with Capacitor.isNativePlatform()===true, or capacitor:// / file://
  if (isCap || proto === 'capacitor:' || proto === 'file:') return true;
  // Static GitHub Pages hosting (no Node backend running on origin)
  if (host.endsWith('github.io')) return true;
  return false;
}

function notifyConnectionState(offline: boolean, message = '') {
  lastServerConnectionOffline = offline;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(
        new CustomEvent('mss:server-connection', {
          detail: { offline, message },
        })
      );
    } catch {
      // ignore in minimal test globals
    }
  }
}

export function openWhatsAppDirect(phone: string, text: string) {
  const clean = String(phone || '').replace(/\D+/g, '');
  const base = clean ? `https://wa.me/${clean}` : 'https://wa.me/';
  const target = text ? `${base}?text=${encodeURIComponent(text)}` : base;
  const isNative = typeof window !== 'undefined' && Boolean((window as any).Capacitor?.isNativePlatform?.());
  if (isNative) {
    window.location.href = target;
  } else {
    window.open(target, '_blank', 'noopener,noreferrer');
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back to execCommand below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export async function apiFetch<T = any>(url: string, options: RequestInit = {}): Promise<T> {
  const customBase = getServerUrl();
  const useLocalPhoneStore = isPureLocalRuntime();

  if (useLocalPhoneStore) {
    isStaticPreviewMode = true;
    notifyConnectionState(false);
    return (await handleDemoRequest(url, options)) as T;
  }

  isStaticPreviewMode = false;
  const fullUrl = customBase && url.startsWith('/') ? `${customBase}${url}` : url;
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const headers: Record<string, string> = isFormData ? {} : { 'Content-Type': 'application/json' };
  const pairingToken = getServerPairingToken();
  if (pairingToken) {
    headers['X-Store-Pairing-Token'] = pairingToken;
  }

  try {
    const res = await fetch(fullUrl, {
      ...options,
      headers: { ...headers, ...(options.headers as Record<string, string>) },
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const msg = 'انقطع الاتصال بالخادم أو استلمنا استجابة غير متوقعة — يرجى التحقق من تشغيل الخادم وإعادة المحاولة';
      notifyConnectionState(true, msg);
      throw new Error(msg);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      notifyConnectionState(false);
      const err: any = new Error(data.error || `خطأ من الخادم (${res.status})`);
      err.statusCode = res.status;
      err.payload = data;
      throw err;
    }
    notifyConnectionState(false);
    return data as T;
  } catch (err: any) {
    if (err instanceof TypeError || /Failed to fetch|NetworkError|ECONNREFUSED|fetch failed/i.test(String(err?.message || ''))) {
      const msg = 'انقطع الاتصال بالخادم — تحقق من اتصالك بالشبكة أو اضغط «إعادة المحاولة»';
      notifyConnectionState(true, msg);
      throw new Error(msg);
    }
    throw err;
  }
}

export function fmtSar(n?: number) {
  return `${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ر.س`;
}

export function fmtYer(n?: number) {
  return `${Math.round(Number(n || 0)).toLocaleString('en-US')} ر.ي`;
}

export const STATUS_META: Record<string, { label: string; color: string }> = {
  quoted: { label: 'تسعير فقط', color: 'bg-slate-100 text-slate-700' },
  confirmed: { label: 'مؤكد بالسلة', color: 'bg-blue-100 text-blue-700' },
  ordered: { label: 'تم الطلب', color: 'bg-indigo-100 text-indigo-700' },
  shipping: { label: 'في الشحن', color: 'bg-amber-100 text-amber-800' },
  arrived: { label: 'وصلت (للفرز)', color: 'bg-rose-100 text-rose-700' },
  sorted: { label: 'تم الفرز ✅', color: 'bg-emerald-100 text-emerald-700' },
  delivered: { label: 'تم التسليم', color: 'bg-teal-100 text-teal-800' },
  cancelled: { label: 'ملغي', color: 'bg-red-100 text-red-700' },
};

export const BATCH_STATUS_META: Record<string, { label: string; color: string }> = {
  collecting: { label: 'جاري التجميع', color: 'bg-blue-100 text-blue-700' },
  ordered: { label: 'تم رفع الطلب', color: 'bg-indigo-100 text-indigo-700' },
  shipping: { label: 'في الشحن', color: 'bg-amber-100 text-amber-800' },
  arrived: { label: 'وصلت وجاهزة للفرز', color: 'bg-rose-100 text-rose-700' },
  completed: { label: 'مكتملة ومسلّمة', color: 'bg-emerald-100 text-emerald-700' },
};
