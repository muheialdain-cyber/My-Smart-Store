import React, { useState } from 'react';
import {
  MessageSquare,
  ShoppingBag,
  TrendingUp,
  ScanLine,
  Sparkles,
  Check,
  X,
  QrCode,
  Wifi,
  Calculator,
  Copy,
  AlertCircle,
  Wallet,
  Download,
} from 'lucide-react';
import { DashboardData } from '../types';
import { apiFetch, fmtSar, fmtYer, copyTextSafe } from '../api';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

interface Props {
  data: DashboardData | null;
  updatedAt?: number;
  isFetching?: boolean;
  onRefresh: () => void;
  onNavigate: (tab: string) => void;
  onOpenDownload?: () => void;
}

export default function DashboardView({ data, updatedAt, isFetching, onRefresh, onNavigate, onOpenDownload }: Props) {
  const { notify } = useToast();
  const [quickRedPrice, setQuickRedPrice] = useState('');
  const [quickCurr, setQuickCurr] = useState<'SAR' | 'USD'>('SAR');
  const [quickResult, setQuickResult] = useState<any>(null);
  const [calcBusy, setCalcBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);

  if (!data) {
    return (
      <div className="p-8 text-center text-slate-400">جاري تحميل لوحة التحكم...</div>
    );
  }

  const { stats, whatsapp, settings, recentDrafts } = data;

  async function handleQuickCalc(e: React.FormEvent) {
    e.preventDefault();
    if (!quickRedPrice || calcBusy) return;
    setCalcBusy(true);
    try {
      const res = await apiFetch('/api/shein/lookup', {
        method: 'POST',
        body: JSON.stringify({ manualRedPrice: Number(quickRedPrice), sourceCurrency: quickCurr }),
      });
      setQuickResult(res);
    } catch (err: any) {
      notify('error', err?.message || 'تعذر حساب السعر');
    } finally {
      setCalcBusy(false);
    }
  }

  async function handleApproveDraft(id: number) {
    setBusyId(id);
    try {
      const res = await apiFetch(`/api/messages/${id}/approve`, { method: 'POST', body: JSON.stringify({}) });
      if (res?.delivery?.delivered) {
        notify('success', 'تم إرسال الرد عبر واتساب بنجاح ✓');
      } else {
        notify(
          'warn',
          'فشل الإرسال المباشر لأن واتساب غير متصل حالياً — بقيت الرسالة محفوظة في المحادثة لإعادة الإرسال فور الاتصال.',
          { sticky: true }
        );
      }
      onRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر اعتماد وإرسال الرد');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRejectDraft(id: number) {
    setBusyId(id);
    try {
      await apiFetch(`/api/messages/${id}/reject`, { method: 'POST' });
      notify('info', 'تم إلغاء المسودة');
      onRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر إلغاء المسودة');
    } finally {
      setBusyId(null);
    }
  }

  async function changeBotMode(mode: string) {
    if (modeBusy) return;
    setModeBusy(true);
    try {
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ bot_mode: mode }),
      });
      notify('success', 'تم تحديث وضع الرد التلقائي ✓');
      onRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تغيير وضع الرد');
    } finally {
      setModeBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-bold text-slate-500">نظرة عامة على المبيعات والأرباح والردود</div>
        <PageRefreshBar updatedAt={updatedAt} isFetching={isFetching} onRefresh={onRefresh} />
      </div>

      {/* Top Status Banner */}
      <div className="bg-gradient-to-l from-rose-600 via-rose-500 to-pink-600 rounded-2xl p-6 text-white shadow-lg shadow-rose-200/60">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-rose-100 text-sm mb-1">
              <Sparkles className="w-4 h-4" />
              <span>لوحة إدارة المتجر والطلبات</span>
            </div>
            <h1 className="text-2xl font-extrabold">{settings.store_name}</h1>
            <p className="text-rose-100 text-sm mt-1">
              سعر الصرف المعتمد: <strong>1 ريال سعودي = {settings.sar_to_yer_rate} ريال يمني</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Bot Mode Switcher */}
            <div className="bg-white/15 backdrop-blur rounded-xl p-1 flex items-center text-xs font-semibold">
              {[
                { id: 'approve', label: 'بموافقتك' },
                { id: 'auto', label: 'رد تلقائي' },
                { id: 'manual', label: 'إيقاف البوت' },
              ].map((m) => (
                <button
                  key={m.id}
                  disabled={modeBusy}
                  onClick={() => changeBotMode(m.id)}
                  className={`px-3 py-1.5 rounded-lg transition cursor-pointer disabled:opacity-50 ${
                    settings.bot_mode === m.id
                      ? 'bg-white text-rose-600 shadow-sm'
                      : 'text-white/90 hover:bg-white/10'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {onOpenDownload && (
              <button
                onClick={onOpenDownload}
                className="flex items-center gap-2 bg-slate-900/90 hover:bg-slate-900 text-white px-4 py-2 rounded-xl text-sm font-bold shadow-sm transition cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>تحميل التطبيق</span>
              </button>
            )}

            <button
              onClick={() => onNavigate('settings')}
              className="flex items-center gap-2 bg-white text-slate-900 hover:bg-rose-50 px-4 py-2 rounded-xl text-sm font-bold shadow-sm transition cursor-pointer"
            >
              {whatsapp.status === 'connected' ? (
                <>
                  <Wifi className="w-4 h-4 text-emerald-600" />
                  <span className="text-emerald-700">واتساب متصل</span>
                </>
              ) : (
                <>
                  <QrCode className="w-4 h-4 text-rose-600" />
                  <span>ربط واتساب</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* P3-B5: Human Handoff Alert Banner */}
      {(stats.needsHumanCount || 0) > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-rose-900">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
            <div className="text-xs sm:text-sm font-bold">
              توجد <strong>{stats.needsHumanCount}</strong> محادثة تطلب التحدث معكِ مباشرة (تم إيقاف البوت لها تلقائياً).
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('chats')}
            className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer"
          >
            فتح المحادثات والرد الآن ←
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div
          onClick={() => onNavigate('customers')}
          className="bg-white rounded-2xl p-5 border border-slate-100 shadow-sm hover:shadow-md transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-slate-500">إجمالي المبيعات</span>
            <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <ShoppingBag className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-extrabold text-slate-900">{fmtSar(stats.totalRevenueSar)}</div>
          <div className="text-sm font-bold text-rose-600 mt-0.5">{fmtYer(stats.totalRevenueYer)}</div>
          <div className="text-xs text-slate-400 mt-2">
            {stats.customersCount} زبونات{stats.suppliersCount ? ` • ${stats.suppliersCount} تجار` : ''} • {stats.totalPieces} قطعة مؤكدة
          </div>
        </div>

        <div
          onClick={() => onNavigate('reports')}
          className="bg-white rounded-2xl p-5 border border-slate-100 shadow-sm hover:shadow-md transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-slate-500">صافي الربح التقديري</span>
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-extrabold text-emerald-700">{fmtSar(stats.totalProfitSar)}</div>
          <div className="text-sm font-bold text-emerald-600 mt-0.5">{fmtYer(stats.totalProfitYer)}</div>
          <div className="text-xs text-slate-400 mt-2">
            تكلفة الشراء: {fmtSar(stats.totalCostSar)} • الشحن المحصّل{' '}
            {settings.include_shipping_in_profit === '1' ? '(ضمن الربح)' : '(منفصل عن الربح)'}:{' '}
            {fmtSar(stats.totalShippingCollectedSar ?? stats.totalShippingSar ?? 0)} • {stats.batchesCount} دفعات
          </div>
        </div>

        <div
          onClick={() => onNavigate('customers')}
          className="bg-white rounded-2xl p-5 border border-slate-100 shadow-sm hover:shadow-md transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-slate-500">المتبقي للتحصيل من الزبونات</span>
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <Wallet className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-extrabold text-amber-700">{fmtSar(stats.totalRemainingSar)}</div>
          <div className="text-sm font-bold text-amber-600 mt-0.5">{fmtYer(stats.totalRemainingYer)}</div>
          <div className="text-xs text-slate-400 mt-2">
            المدفوع (عربون): {fmtSar(stats.totalPaidSar)} ({fmtYer(stats.totalPaidYer)})
          </div>
        </div>

        <div
          onClick={() => onNavigate('sorter')}
          className="bg-white rounded-2xl p-5 border border-slate-100 shadow-sm hover:shadow-md transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-sm font-semibold text-slate-500">قطع وصلت وبانتظار الفرز</span>
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <ScanLine className="w-5 h-5" />
            </div>
          </div>
          <div className="text-2xl font-extrabold text-indigo-700">{stats.awaitingSort} قطعة</div>
          <div className="text-sm font-semibold text-slate-500 mt-0.5">
            تم فرز {stats.sortedItems} قطعة بنجاح
          </div>
          <div className="text-xs text-indigo-600 font-semibold mt-2">
            اضغطي لفتح ماسح الكاميرا والفرز السريع ←
          </div>
        </div>
      </div>

      {/* Main Two Columns: Pending AI Drafts + Quick Red Price Calculator */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3 bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-rose-600" />
              <h2 className="text-lg font-bold text-slate-900">ردود البوت بانتظار موافقتك</h2>
              {stats.pendingDrafts > 0 && (
                <span className="bg-rose-100 text-rose-700 text-xs font-bold px-2.5 py-0.5 rounded-full">
                  {stats.pendingDrafts} جديد
                </span>
              )}
            </div>
            <button
              onClick={() => onNavigate('chats')}
              className="text-xs font-bold text-rose-600 hover:underline cursor-pointer"
            >
              فتح كل المحادثات ←
            </button>
          </div>

          {recentDrafts.length === 0 ? (
            <div className="text-center py-10 bg-slate-50 rounded-xl border border-dashed border-slate-200">
              <Sparkles className="w-8 h-8 text-slate-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-600">لا توجد ردود بانتظار الموافقة حالياً</p>
              <p className="text-xs text-slate-400 mt-1">
                ستظهر هنا الردود التلقائية المقترحة فور وصول رسائل جديدة من الزبونات
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button
                  onClick={() => onNavigate('customers')}
                  className="text-xs bg-rose-600 text-white px-4 py-2 rounded-lg font-bold hover:bg-rose-700 cursor-pointer"
                >
                  إضافة زبونة وطلب جديد
                </button>
                <button
                  onClick={() => onNavigate('chats')}
                  className="text-xs bg-white border border-slate-200 text-slate-700 px-4 py-2 rounded-lg font-bold hover:bg-slate-50 cursor-pointer"
                >
                  فتح المحادثات
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {recentDrafts.map((d) => (
                <div key={d.id} className="p-4 rounded-xl bg-rose-50/50 border border-rose-100">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2">
                      <span className="w-7 h-7 rounded-full bg-rose-600 text-white text-xs font-bold flex items-center justify-center">
                        #{d.bag_number}
                      </span>
                      <div>
                        <div className="font-bold text-sm text-slate-900">{d.customer_name}</div>
                        <div className="text-xs text-slate-400">{d.customer_phone || 'محادثة واتساب'}</div>
                      </div>
                    </div>
                    <span className="text-[11px] bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full font-bold">
                      مسودة مقترحة
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 whitespace-pre-line bg-white p-3 rounded-lg border border-rose-100/80 leading-relaxed">
                    {d.body}
                  </p>
                  <div className="flex items-center gap-2 mt-3">
                    <button
                      disabled={busyId === d.id}
                      onClick={() => handleApproveDraft(d.id)}
                      className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold py-2 rounded-lg transition cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-4 h-4" />
                      {busyId === d.id ? 'جاري الإرسال...' : 'اعتماد وإرسال للزبونة'}
                    </button>
                    <button
                      disabled={busyId === d.id}
                      onClick={() => handleRejectDraft(d.id)}
                      className="px-3 py-2 bg-white hover:bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-bold transition cursor-pointer disabled:opacity-50"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Quick Red-Price Calculator */}
        <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-100 shadow-sm p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2 mb-4">
              <Calculator className="w-5 h-5 text-rose-600" />
              <h2 className="text-lg font-bold text-slate-900">حاسبة «السعر الأحمر» السريعة</h2>
            </div>

            <form onSubmit={handleQuickCalc} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  السعر الأحمر الظاهر في شي إن
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    step="0.01"
                    placeholder="مثلاً: 65"
                    value={quickRedPrice}
                    onChange={(e) => setQuickRedPrice(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                  <select
                    value={quickCurr}
                    onChange={(e) => setQuickCurr(e.target.value as 'SAR' | 'USD')}
                    className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm font-bold bg-slate-50"
                  >
                    <option value="SAR">ر.س</option>
                    <option value="USD">دولار $</option>
                  </select>
                </div>
              </div>

              <button
                type="submit"
                disabled={calcBusy || !quickRedPrice}
                className="w-full bg-rose-600 hover:bg-rose-700 text-white font-bold py-2.5 rounded-xl text-sm transition cursor-pointer disabled:opacity-50"
              >
                {calcBusy ? 'جاري الحساب...' : 'احسبي السعر بالريال السعودي واليمني'}
              </button>
            </form>

            {quickResult?.pricing && (
              <div className="mt-4 p-4 rounded-xl bg-gradient-to-br from-emerald-50 to-teal-50 border border-emerald-200 space-y-2">
                <div className="flex justify-between text-xs text-slate-600">
                  <span>السعر الأحمر (تكلفة):</span>
                  <span className="font-bold">{fmtSar(quickResult.pricing.red_price_sar)}</span>
                </div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>العمولة + الشحن:</span>
                  <span className="font-bold">
                    {fmtSar(quickResult.pricing.commission_sar)} + {fmtSar(quickResult.pricing.shipping_sar)}
                  </span>
                </div>
                <div className="border-t border-emerald-200 pt-2 flex justify-between items-center">
                  <span className="text-sm font-bold text-emerald-900">السعر النهائي للزبونة:</span>
                  <div className="text-left">
                    <div className="text-lg font-extrabold text-emerald-700">
                      {fmtSar(quickResult.pricing.unit_sell_sar)}
                    </div>
                    <div className="text-sm font-bold text-rose-600">
                      {fmtYer(quickResult.pricing.unit_sell_yer)}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await copyTextSafe(quickResult.suggestedReply || '');
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="w-full mt-2 flex items-center justify-center gap-1.5 bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copied ? 'تم نسخ الرد الجاهز للواتساب ✓' : 'نسخ الرد الجاهز لإرساله للزبونة'}
                </button>
              </div>
            )}
          </div>

          <div className="mt-4 pt-4 border-t border-slate-100 flex items-start gap-2 text-xs text-slate-500">
            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
            <span>
              للصق رابط أو كود قطعة شي إن وإضافتها مباشرة لسلة أي زبونة، افتحي صفحة{' '}
              <button onClick={() => onNavigate('shein')} className="text-rose-600 font-bold underline cursor-pointer">
                تسعير شي إن
              </button>
              .
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
