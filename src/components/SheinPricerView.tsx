import React, { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Search,
  Sparkles,
  Copy,
  ShoppingCart,
  Send,
  ExternalLink,
  AlertTriangle,
  Check,
  ImagePlus,
  Loader2,
} from 'lucide-react';
import { Customer } from '../types';
import { apiFetch, fmtSar, fmtYer, openWhatsAppDirect, copyTextSafe } from '../api';
import { invalidateStoreQueries } from '../queryClient';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

interface Props {
  onGlobalRefresh: () => void;
}

export default function SheinPricerView({ onGlobalRefresh }: Props) {
  const { notify } = useToast();
  const [urlOrSku, setUrlOrSku] = useState('');
  const [manualRedPrice, setManualRedPrice] = useState('');
  const [currency, setCurrency] = useState<'SAR' | 'USD'>('SAR');
  const [quantity, setQuantity] = useState('1');
  const [size, setSize] = useState('');
  const [color, setColor] = useState('');
  const [title, setTitle] = useState('');
  const [sku, setSku] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [addingBusy, setAddingBusy] = useState(false);
  const [aiImageLoading, setAiImageLoading] = useState(false);
  const [aiInsight, setAiInsight] = useState<any>(null);
  const [result, setResult] = useState<any>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [copied, setCopied] = useState(false);

  const customersQuery = useQuery<Customer[]>({
    queryKey: ['customers'],
    queryFn: () => apiFetch<Customer[]>('/api/customers'),
    refetchInterval: 15000,
  });

  const customers = customersQuery.data ?? [];

  useEffect(() => {
    if (!selectedCustomerId && customers.length > 0) {
      setSelectedCustomerId(String(customers[0].id));
    }
  }, [customers, selectedCustomerId]);

  async function runLookup(overrides?: {
    redPrice?: number;
    skuVal?: string;
    urlVal?: string;
    titleVal?: string;
    queryVal?: string;
    curr?: 'SAR' | 'USD';
    qty?: number;
  }) {
    setLoading(true);
    try {
      const targetInput = overrides?.urlVal ?? urlOrSku.trim();
      const isUrl = /^https?:\/\//i.test(targetInput);
      const effRed = overrides?.redPrice ?? Number(manualRedPrice || 0);
      const effCurr = overrides?.curr ?? currency;
      const effQty = overrides?.qty ?? Number(quantity || 1);
      const effSku = overrides?.skuVal ?? (!isUrl ? targetInput || sku : sku);
      const res = await apiFetch('/api/shein/lookup', {
        method: 'POST',
        body: JSON.stringify({
          url: isUrl ? targetInput : '',
          sku: effSku,
          query: overrides?.queryVal ?? (overrides?.titleVal || title),
          manualRedPrice: effRed,
          sourceCurrency: effCurr,
          quantity: effQty,
        }),
      });
      setResult(res);
      if (res.info?.title && !overrides?.titleVal && !title) setTitle(res.info.title);
      if (res.info?.sku && !sku) setSku(res.info.sku);
      if (res.info?.imageUrl && !imageUrl) setImageUrl(res.info.imageUrl);
      if (res.info?.redPrice > 0 && !manualRedPrice) {
        setManualRedPrice(String(res.info.redPrice));
      }
    } catch (err: any) {
      notify('error', err?.message || 'تعذر فحص السعر');
    } finally {
      setLoading(false);
    }
  }

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    await runLookup();
  }

  async function handleAnalyzePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAiImageLoading(true);
    setAiInsight(null);
    try {
      const previewUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(file);
      });
      if (previewUrl) setImageUrl(previewUrl);

      const fd = new FormData();
      fd.append('image', file);
      if (title.trim()) fd.append('text', title.trim());
      const res = await apiFetch('/api/ai/analyze-image', { method: 'POST', body: fd });
      setAiInsight(res);

      if (res.productTitle) setTitle(res.productTitle);
      if (res.sku) {
        setSku(res.sku);
        if (!urlOrSku.trim()) setUrlOrSku(res.sku);
      }
      if (res.size) setSize(res.size);
      if (res.color) setColor(res.color);

      if (res.visibleRedPrice > 0) {
        const curr = res.currency === 'USD' ? 'USD' : 'SAR';
        setCurrency(curr);
        setManualRedPrice(String(res.visibleRedPrice));
        await runLookup({
          redPrice: res.visibleRedPrice,
          skuVal: res.sku || '',
          titleVal: res.productTitle || '',
          queryVal: res.searchKeywordsEn || res.productTitle || '',
          curr,
          qty: Number(res.quantity || quantity || 1),
        });
      }
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تحليل الصورة');
    } finally {
      setAiImageLoading(false);
    }
  }

  async function addToCustomerCart(andSendQuote = false) {
    if (!selectedCustomerId || !result?.pricing || addingBusy) return;
    setAddingBusy(true);
    try {
      const fd = new FormData();
      fd.append('customer_id', selectedCustomerId);
      fd.append('source_type', 'shein');
      fd.append('supplier_name', 'SHEIN');
      fd.append('title', title || result.info?.title || `منتج شي إن ${sku}`);
      fd.append('sku', sku || result.info?.sku || '');
      fd.append(
        'product_url',
        /^https?:\/\//i.test(urlOrSku.trim()) ? urlOrSku.trim() : result.info?.url || aiInsight?.sheinSearchUrl || ''
      );
      fd.append('image_url', imageUrl || result.info?.imageUrl || '');
      fd.append('size', size);
      fd.append('color', color);
      fd.append('quantity', quantity);
      fd.append('red_price_sar', String(result.pricing.red_price_sar));
      fd.append('original_price_sar', String(result.pricing.original_price_sar));
      fd.append('status', andSendQuote ? 'quoted' : 'confirmed');

      await apiFetch('/api/order-items', { method: 'POST', body: fd });

      if (andSendQuote && result.suggestedReply) {
        const sendRes = await apiFetch(`/api/chats/${selectedCustomerId}/send`, {
          method: 'POST',
          body: JSON.stringify({ body: result.suggestedReply }),
        });
        if (sendRes?.delivery?.delivered) {
          notify('success', 'تم إرسال التسعير لواتساب الزبونة مباشرة ✓');
        } else {
          const cust = customers.find((c) => String(c.id) === selectedCustomerId);
          if (cust?.phone) openWhatsAppDirect(cust.phone, result.suggestedReply);
          notify('warn', 'واتساب غير متصل حالياً — تم فتح رسالة التسعير الجاهزة للإرسال اليدوي ✓');
        }
      } else {
        notify('success', 'تمت إضافة القطعة إلى سلة الزبونة ودفعة شي إن بنجاح ✓');
      }
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر حفظ القطعة في السلة');
    } finally {
      setAddingBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">محرك تسعير شي إن — «السعر الأحمر»</h1>
          <p className="text-xs text-slate-500">
            الصقي رابط المنتج أو كود SKU أو ارفعي صورة من شي إن لتحليلها وحساب السعر النهائي بالريال السعودي واليمني
          </p>
        </div>
        <PageRefreshBar
          updatedAt={customersQuery.dataUpdatedAt}
          isFetching={customersQuery.isFetching}
          onRefresh={() => customersQuery.refetch()}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-sm p-6">
          <div className="mb-4 p-3.5 rounded-2xl bg-gradient-to-r from-indigo-50 via-purple-50 to-rose-50 border border-indigo-200/80 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-indigo-950 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-indigo-600" />
                  قراءة صورة أو لقطة شاشة بالذكاء الاصطناعي
                </div>
                <div className="text-[11px] text-slate-600">
                  يستخرج الاسم والكود والسعر الأحمر إن ظهر، ويقترح رابط البحث في شي إن والكتالوج فوراً
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer shrink-0 shadow-sm">
                {aiImageLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
                {aiImageLoading ? 'جاري التحليل...' : 'رفع صورة منتج'}
                <input type="file" accept="image/*" onChange={handleAnalyzePhoto} className="hidden" disabled={aiImageLoading} />
              </label>
            </div>

            {aiInsight && (
              <div className="p-2.5 rounded-xl bg-white/90 border border-indigo-100 text-xs space-y-1.5">
                {aiInsight.productTitle && (
                  <div className="font-bold text-slate-900">
                    🛍️ المنتج المتوقع: {aiInsight.productTitle}
                    {aiInsight.sku ? <span className="font-mono text-rose-600 mr-1.5">({aiInsight.sku})</span> : null}
                  </div>
                )}
                {aiInsight.visualDescriptionAr && (
                  <div className="text-[11px] text-slate-600">{aiInsight.visualDescriptionAr}</div>
                )}
                {aiInsight.matchedCatalog && (
                  <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900">
                    ✅ مطابق في كتالوج التجار: <strong>{aiInsight.matchedCatalog.title}</strong> — البيع:{' '}
                    {fmtSar(aiInsight.matchedCatalog.sell_sar)} ({fmtYer(aiInsight.matchedCatalog.sell_yer)})
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {aiInsight.sheinSearchUrl && (
                    <a
                      href={aiInsight.sheinSearchUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-2.5 py-1 rounded-lg font-bold text-[11px]"
                    >
                      بحث عن المنتج في شي إن <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {aiInsight.needsGeminiKey && (
                    <span className="text-[11px] text-amber-700 font-semibold">
                      💡 فعّلي خدمة القراءة الذكية للصور من الإعدادات لقراءة السعر والتفاصيل تلقائياً.
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          <form onSubmit={handleLookup} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                رابط منتج شي إن أو كود الـ SKU (اختياري)
              </label>
              <input
                type="text"
                placeholder="https://ar.shein.com/... أو مثلاً sz240815482910"
                value={urlOrSku}
                onChange={(e) => setUrlOrSku(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-rose-700 mb-1">❤️ السعر الأحمر بالموقع</label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="اتركيه فارغاً للجلب التلقائي"
                  value={manualRedPrice}
                  onChange={(e) => setManualRedPrice(e.target.value)}
                  className="w-full rounded-xl border border-rose-200 bg-rose-50/30 px-3 py-2.5 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">عملة الموقع</label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as 'SAR' | 'USD')}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold bg-slate-50"
                >
                  <option value="SAR">ريال سعودي (SAR)</option>
                  <option value="USD">دولار أمريكي (USD)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">الكمية</label>
                <input
                  type="number"
                  min={1}
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                placeholder="اسم القطعة (اختياري)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
              <input
                placeholder="المقاس (S, M, L, 38..)"
                value={size}
                onChange={(e) => setSize(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
              <input
                placeholder="اللون"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                className="rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={loading || (!urlOrSku.trim() && !manualRedPrice)}
              className="w-full flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white py-3 rounded-xl font-bold text-sm transition cursor-pointer disabled:opacity-50"
            >
              <Search className="w-4 h-4" />
              {loading ? 'جاري فحص شي إن وحساب السعر...' : 'فحص السعر الأحمر وحساب التكلفة'}
            </button>
          </form>

          {result?.info?.error && (
            <div className="mt-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <div>{result.info.error}</div>
                {result.info.searchUrl && (
                  <a
                    href={result.info.searchUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-rose-700 font-bold underline"
                  >
                    فتح البحث في موقع شي إن الآن <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Result Breakdown Card */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-sm p-6 flex flex-col justify-between">
          {!result?.pricing ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 text-slate-400">
              <Sparkles className="w-10 h-10 mb-2 text-rose-200" />
              <p className="text-sm font-semibold">أدخلي السعر الأحمر أو رابط شي إن لعرض التفصيل هنا</p>
            </div>
          ) : (
            <div className="space-y-4">
              {imageUrl && (
                <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border">
                  <img src={imageUrl} alt={title} className="w-16 h-16 rounded-lg object-cover" />
                  <div className="min-w-0 flex-1">
                    <div className="font-bold text-sm text-slate-900 truncate">{title}</div>
                    {sku && <div className="text-xs font-mono text-slate-500">SKU: {sku}</div>}
                    {result.info?.url && (
                      <a
                        href={result.info.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-rose-600 font-bold mt-0.5"
                      >
                        فتح في شي إن <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              )}

              <div className="p-4 rounded-2xl bg-gradient-to-br from-rose-50 to-pink-50 border border-rose-200 space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">السعر الأحمر (تكلفة القطعة):</span>
                  <strong className="text-rose-700">{fmtSar(result.pricing.red_price_sar)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">العمولة / الربح:</span>
                  <strong className="text-emerald-700">+{fmtSar(result.pricing.commission_sar)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">الشحن المضاف للقطعة (منفصل):</span>
                  <strong>+{fmtSar(result.pricing.shipping_sar)}</strong>
                </div>
                <div className="border-t border-rose-200 pt-2.5 flex justify-between items-center">
                  <span className="font-extrabold text-slate-900">السعر النهائي للزبونة:</span>
                  <div className="text-left">
                    <div className="text-xl font-extrabold text-slate-900">{fmtSar(result.pricing.total_sell_sar)}</div>
                    <div className="text-base font-extrabold text-rose-600">{fmtYer(result.pricing.total_sell_yer)}</div>
                  </div>
                </div>
                <div className="text-xs text-emerald-700 font-bold pt-1">
                  صافي ربحك في هذا الطلب: {fmtSar(result.pricing.net_profit_sar)} ({fmtYer(result.pricing.net_profit_yer)})
                </div>
              </div>

              <div className="space-y-2.5 pt-2 border-t border-slate-100">
                <label className="block text-xs font-bold text-slate-600">اختاري الزبونة:</label>
                {customers.length === 0 ? (
                  <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                    أضيفي زبونة أولاً من صفحة «سلال الزبونات والفواتير» لتتمكني من إضافة القطع لسلتها.
                  </div>
                ) : (
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  >
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        كيس #{c.bag_number} — {c.name} ({c.phone || 'بدون رقم'})
                      </option>
                    ))}
                  </select>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    disabled={addingBusy || !selectedCustomerId}
                    onClick={() => addToCustomerCart(false)}
                    className="flex items-center justify-center gap-1.5 bg-rose-600 hover:bg-rose-700 text-white py-2.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    {addingBusy ? 'جاري الحفظ...' : 'إضافة مؤكدة للسلة'}
                  </button>
                  <button
                    disabled={addingBusy || !selectedCustomerId}
                    onClick={() => addToCustomerCart(true)}
                    className="flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    إرسال السعر بالواتساب
                  </button>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    await copyTextSafe(result.suggestedReply || '');
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="w-full flex items-center justify-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 py-2 rounded-xl text-xs font-bold cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                  {copied ? 'تم نسخ رسالة التسعير ✓' : 'نسخ نص الرد للزبونة'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
