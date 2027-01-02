import React, { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Html5Qrcode } from 'html5-qrcode';
import { BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import {
  Camera,
  CameraOff,
  Search,
  Send,
  Package,
  Sparkles,
  ShoppingBag,
} from 'lucide-react';
import { OrderItem } from '../types';
import { apiFetch, fmtSar, fmtYer, STATUS_META, openWhatsAppDirect } from '../api';
import { isNativeAndroid } from '../nativeWhatsApp';
import { invalidateStoreQueries } from '../queryClient';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

interface Props {
  onGlobalRefresh: () => void;
}

function playBeep() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 920;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 160);
  } catch {
    // ignore audio errors
  }
}

export default function SorterView({ onGlobalRefresh }: Props) {
  const { notify } = useToast();
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<OrderItem[]>([]);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastCodeRef = useRef<string>('');
  const onAndroid = isNativeAndroid();

  const arrivedQuery = useQuery<OrderItem[]>({
    queryKey: ['sorter-arrived'],
    queryFn: () => apiFetch<OrderItem[]>('/api/order-items?status=arrived'),
    refetchInterval: 10000,
  });

  const arrivedList = arrivedQuery.data ?? [];

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  async function lookupCode(code: string) {
    const clean = code.trim();
    if (!clean) return;
    setQuery(clean);
    setLookupBusy(true);
    try {
      const res = await apiFetch<{ matches: OrderItem[] }>(`/api/sorter/lookup?q=${encodeURIComponent(clean)}`);
      setMatches(res.matches || []);
      if (res.matches?.length > 0) {
        playBeep();
      } else {
        notify('info', `لا توجد قطعة مطابقة للكود أو الاسم «${clean}»`);
      }
    } catch (err: any) {
      notify('error', err?.message || 'تعذر البحث عن القطعة');
    } finally {
      setLookupBusy(false);
    }
  }

  async function startCamera() {
    setCameraError('');
    setCameraBusy(true);

    try {
      // P2-8: On Android APK use native Google MLKit Barcode Scanning (zero DOM/WebView crash!)
      if (onAndroid) {
        try {
          const perm = await BarcodeScanner.requestPermissions();
          if (perm.camera !== 'granted' && perm.camera !== 'limited') {
            setCameraError('يرجى السماح بصلاحية الكاميرا من إعدادات الهاتف لمسح الباركود.');
            return;
          }
          const { barcodes } = await BarcodeScanner.scan();
          const rawVal = barcodes?.[0]?.rawValue || barcodes?.[0]?.displayValue || '';
          if (rawVal) {
            await lookupCode(rawVal);
          }
          return;
        } catch (mlErr: any) {
          if (/cancel/i.test(String(mlErr?.message || ''))) return;
          // Fall through cleanly to isolated HTML5 scanner if Google Play Services MLKit is missing on device
        }
      }

      // P2-8: Browser fallback — `#smart-store-barcode-host` is ALWAYS empty of React children!
      await stopCamera();
      const hostEl = document.getElementById('smart-store-barcode-host');
      if (!hostEl) {
        setCameraError('تعذر العثور على حاوية الكاميرا.');
        return;
      }
      hostEl.innerHTML = '';
      const scanner = new Html5Qrcode('smart-store-barcode-host');
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: { width: 250, height: 130 } },
        (decodedText) => {
          if (decodedText && decodedText !== lastCodeRef.current) {
            lastCodeRef.current = decodedText;
            lookupCode(decodedText);
            setTimeout(() => {
              lastCodeRef.current = '';
            }, 3000);
          }
        },
        () => {}
      );
      setCameraActive(true);
    } catch (err: any) {
      setCameraActive(false);
      setCameraError(
        'تعذر فتح الكاميرا (تأكدي من إعطاء صلاحية الكاميرا أو استخدمي البحث السريع بالكود أدناه).'
      );
      notify('warn', 'تعذر تشغيل الكاميرا — يمكنك البحث بالكود أو اختيار القطعة من القائمة أدناه');
    } finally {
      setCameraBusy(false);
    }
  }

  async function stopCamera() {
    const sc = scannerRef.current;
    scannerRef.current = null;
    if (sc) {
      try {
        if (sc.isScanning) {
          await sc.stop();
        }
        sc.clear();
      } catch {
        // ignore cleanup race
      }
    }
    const hostEl = document.getElementById('smart-store-barcode-host');
    if (hostEl) hostEl.innerHTML = '';
    setCameraActive(false);
  }

  async function handleMarkSorted(item: OrderItem, notifyCustomer: boolean) {
    setBusyId(item.id);
    try {
      const res = await apiFetch(`/api/sorter/mark-sorted/${item.id}`, {
        method: 'POST',
        body: JSON.stringify({ notifyCustomer }),
      });
      playBeep();
      if (notifyCustomer && !res.delivery?.delivery?.delivered && item.customer_phone) {
        const remText = item.customer_totals
          ? `\n💳 المتبقي: ${fmtSar(item.customer_totals.remaining_sar)} (${fmtYer(item.customer_totals.remaining_yer)})`
          : '';
        openWhatsAppDirect(
          item.customer_phone,
          `بشرى سارة يا ${item.customer_name} 🎉🌸\nوصلت طلبيتك وتم فرزها في الكيس رقم #${item.bag_number} ✅\n🛍️ القطعة: ${item.title}${remText}\nتواصلي معنا لتنسيق الاستلام ✨`
        );
      }
      // P2-5: Use auto-dismissing toast instead of stuck top banner!
      notify(
        'success',
        notifyCustomer
          ? res.delivery?.delivery?.delivered
            ? `تم فرز القطعة في كيس #${item.bag_number} (${item.customer_name}) وإرسال رسالة واتساب «وصل طلبك!» ✓`
            : `تم فرز القطعة في كيس #${item.bag_number} (${item.customer_name}) وفتح واتساب بإشعار الوصول ✓`
          : `تم تسجيل الفرز بنجاح — ضعيها في كيس رقم #${item.bag_number} (${item.customer_name}) ✓`
      );
      invalidateStoreQueries();
      await arrivedQuery.refetch();
      if (query) await lookupCode(query);
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تسجيل الفرز');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">ماسح فرز الطلبيات بالكاميرا (لمن هذه القطعة؟)</h1>
          <p className="text-xs text-slate-500">
            عند وصول شحنة شي إن أو التجار: امسحي باركود الكيس بالكاميرا (أو ابحثي بالكود/الاسم) ليظهر لكِ فوراً اسم الزبونة ورقم كيسها والمبلغ المتبقي
          </p>
        </div>
        <PageRefreshBar
          updatedAt={arrivedQuery.dataUpdatedAt}
          isFetching={arrivedQuery.isFetching}
          onRefresh={() => arrivedQuery.refetch()}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Scanner & Search Panel */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <Camera className="w-4 h-4 text-rose-600" />
              كاميرا مسح باركود كيس شي إن
            </h2>
            {!cameraActive ? (
              <button
                type="button"
                disabled={cameraBusy}
                onClick={startCamera}
                className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <Camera className="w-4 h-4" />
                {cameraBusy ? 'جاري الفتح...' : onAndroid ? 'مسح الباركود بالكاميرا' : 'تشغيل الكاميرا'}
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-900 text-white px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
              >
                <CameraOff className="w-4 h-4" />
                إيقاف الكاميرا
              </button>
            )}
          </div>

          {/* P2-8: Isolated camera wrapper — React NEVER mounts children inside `#smart-store-barcode-host`! */}
          <div
            className={`relative w-full rounded-2xl overflow-hidden bg-slate-900 transition-all ${
              cameraActive ? 'min-h-[240px]' : 'h-32'
            }`}
          >
            <div id="smart-store-barcode-host" className="w-full h-full" />
            {!cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-center text-slate-300 text-xs px-4">
                اضغطي «{onAndroid ? 'مسح الباركود بالكاميرا' : 'تشغيل الكاميرا'}» ووجهيها نحو باركود كيس شي إن المطبوع (كود SKU)
              </div>
            )}
          </div>

          {cameraError && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold">
              {cameraError}
            </div>
          )}

          {/* Manual / USB Barcode Gun Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              lookupCode(query);
            }}
            className="space-y-2 pt-2 border-t border-slate-100"
          >
            <label className="block text-xs font-bold text-slate-700">
              أو أدخلي كود SKU / اسم القطعة / اسم الزبونة يدوياً:
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="مثلاً: sz240815482910 أو فستان"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
              <button
                type="submit"
                disabled={lookupBusy || !query.trim()}
                className="bg-slate-900 hover:bg-slate-800 text-white px-4 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Search className="w-4 h-4" />
                {lookupBusy ? '...' : 'بحث'}
              </button>
            </div>
          </form>
        </div>

        {/* Big Clear Match Result Card */}
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
          <h2 className="font-bold text-sm text-slate-900 mb-4 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-rose-600" />
            نتيجة الفرز الفورية
          </h2>

          {matches.length === 0 ? (
            <div className="text-center py-14 bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-400">
              <Package className="w-10 h-10 mx-auto mb-2 text-slate-300" />
              <p className="text-sm font-semibold">امسحي أي كود أو اختاري قطعة من قائمة الشحنات الواصلة أدناه</p>
            </div>
          ) : (
            <div className="space-y-4">
              {matches.map((m) => (
                <div
                  key={m.id}
                  className="rounded-2xl border-2 border-rose-300 bg-gradient-to-br from-rose-50 via-white to-pink-50 p-5 shadow-md"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-rose-200">
                    <div className="flex items-center gap-3">
                      <div className="px-4 py-2 rounded-2xl bg-rose-600 text-white text-center shadow-sm">
                        <div className="text-[10px] text-rose-100 font-bold">ضعيها في</div>
                        <div className="text-2xl font-black leading-none">كيس #{m.bag_number}</div>
                      </div>
                      <div>
                        <div className="text-xl font-extrabold text-slate-900">{m.customer_name}</div>
                        <div className="text-xs text-slate-500">
                          {m.customer_phone || 'بدون رقم ظاهر'} {m.customer_city && `• ${m.customer_city}`}
                        </div>
                      </div>
                    </div>
                    <span className={`px-3 py-1 rounded-full text-xs font-extrabold ${STATUS_META[m.status]?.color || ''}`}>
                      {STATUS_META[m.status]?.label || m.status}
                    </span>
                  </div>

                  <div className="py-4 flex items-center gap-4">
                    <div className="w-20 h-20 rounded-xl bg-white border border-rose-200 overflow-hidden shrink-0 flex items-center justify-center">
                      {m.image_url ? (
                        <img src={m.image_url} alt={m.title} className="w-full h-full object-cover" />
                      ) : (
                        <ShoppingBag className="w-8 h-8 text-rose-200" />
                      )}
                    </div>
                    <div className="space-y-1 text-sm">
                      <div className="font-extrabold text-slate-900">{m.title}</div>
                      <div className="flex flex-wrap gap-3 text-xs text-slate-600">
                        {m.sku && <span className="font-mono bg-white px-2 py-0.5 rounded border">SKU: {m.sku}</span>}
                        {m.size && <span>المقاس: <strong className="text-slate-900">{m.size}</strong></span>}
                        {m.color && <span>اللون: <strong className="text-slate-900">{m.color}</strong></span>}
                        <span>الكمية: <strong className="text-rose-700">{m.quantity}</strong></span>
                      </div>
                      {m.customer_totals && (
                        <div className="text-xs font-bold text-rose-700 pt-1">
                          المتبقي على الزبونة إجمالاً: {fmtSar(m.customer_totals.remaining_sar)} ({fmtYer(m.customer_totals.remaining_yer)})
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 pt-2">
                    <button
                      disabled={busyId === m.id}
                      onClick={() => handleMarkSorted(m, true)}
                      className="flex-1 flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 px-4 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                      {busyId === m.id ? 'جاري التسجيل...' : 'تأكيد الفرز + إرسال رسالة واتساب «وصل طلبك!»'}
                    </button>
                    <button
                      disabled={busyId === m.id}
                      onClick={() => handleMarkSorted(m, false)}
                      className="bg-white hover:bg-slate-100 text-slate-800 border border-slate-200 py-2.5 px-4 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      تأكيد الفرز فقط
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Visual Gallery of Arrived Unsorted Items */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <h2 className="font-bold text-sm text-slate-900 mb-3">
          كل القطع الواصلة وبانتظار الفرز ({arrivedList.length}) — اضغطي على أي قطعة لفرزها فوراً
        </h2>
        {arrivedList.length === 0 ? (
          <div className="text-center py-8 text-xs text-emerald-600 font-bold">
            ممتاز! لا توجد قطع متبقية بانتظار الفرز حالياً 🎉
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {arrivedList.map((it) => (
              <div
                key={it.id}
                onClick={() => lookupCode(it.sku || it.title)}
                className="p-3.5 rounded-xl border border-slate-200 hover:border-rose-300 hover:bg-rose-50/40 transition cursor-pointer flex items-center gap-3"
              >
                <div className="w-14 h-14 rounded-xl bg-slate-100 border overflow-hidden shrink-0 flex items-center justify-center">
                  {it.image_url ? (
                    <img src={it.image_url} alt={it.title} className="w-full h-full object-cover" />
                  ) : (
                    <Package className="w-6 h-6 text-slate-300" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-extrabold">
                      كيس #{it.bag_number}
                    </span>
                    <span className="font-bold text-xs text-slate-900 truncate">{it.customer_name}</span>
                  </div>
                  <div className="text-xs text-slate-700 font-semibold truncate mt-0.5">{it.title}</div>
                  <div className="text-[11px] text-slate-400 font-mono">
                    {it.sku || 'بدون كود'} • {it.size && `مقاس ${it.size}`} ×{it.quantity}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
