import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Copy, Check, RefreshCw, ShieldOff, ShieldCheck } from 'lucide-react';
import { apiFetch, copyTextSafe, isPureLocalRuntime } from '../api';
import { useToast } from './ToastProvider';

interface PairingStatus {
  enableLanAccess: boolean;
  enforcePairingToken: boolean;
  hasPairingToken: boolean;
  pairingToken: string;
  lanUrls: string[];
}

export default function PairingSecurityCard() {
  const { notify } = useToast();
  const isPureLocal = isPureLocalRuntime();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const pairingQuery = useQuery<PairingStatus>({
    queryKey: ['security-pairing'],
    queryFn: () => apiFetch<PairingStatus>('/api/security/pairing'),
    enabled: !isPureLocal,
    retry: false,
  });

  if (isPureLocal || pairingQuery.isError || !pairingQuery.data) {
    return null;
  }

  const info = pairingQuery.data;

  async function handleToggleLan(enable: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiFetch('/api/security/lan-toggle', {
        method: 'POST',
        body: JSON.stringify({ enable }),
      });
      notify(
        'success',
        enable
          ? 'تم تفعيل الربط بالهاتف وتوليد رمز اقتران آمن ✓ (أعيدي تشغيل البرنامج ليبدأ الاستماع على الشبكة المحلية)'
          : 'تم إيقاف الوصول من الشبكة المحلية والعودة للوضع المحلي المغلق ✓'
      );
      pairingQuery.refetch();
      return res;
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تحديث إعدادات الشبكة');
    } finally {
      setBusy(false);
    }
  }

  async function handleRotate() {
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch('/api/security/pairing/rotate', { method: 'POST' });
      notify('success', 'تم توليد رمز اقتران جديد بنجاح ✓');
      pairingQuery.refetch();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر توليد رمز جديد');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke() {
    if (busy) return;
    if (!confirm('هل تريدين إلغاء رمز الاقتران الحالي وإيقاف أي هاتف مرتبط بالكمبيوتر فوراً؟')) return;
    setBusy(true);
    try {
      await apiFetch('/api/security/pairing/revoke', { method: 'POST' });
      notify('success', 'تم إلغاء رمز الاقتران وإيقاف الربط الخارجي فوراً ✓');
      pairingQuery.refetch();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر إلغاء الرمز');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-slate-900 text-white flex items-center justify-center shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-extrabold text-base text-slate-900">أمان الربط بالهاتف وإضافة المتصفح</h2>
            <p className="text-xs text-slate-500">
              يعمل برنامج الكمبيوتر محلياً ومغلقاً افتراضياً؛ وعند تفعيل الربط بالهاتف يُشترط رمز الاقتران لكل طلب أو صورة
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => handleToggleLan(!info.enableLanAccess)}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50 ${
            info.enableLanAccess
              ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
              : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          {info.enableLanAccess ? 'الربط بالهاتف مفعّل (اضغطي للإيقاف)' : 'تفعيل الربط بالهاتف على الواي فاي'}
        </button>
      </div>

      <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold text-slate-700">رمز الاقتران السري الحالي:</span>
          {info.hasPairingToken ? (
            <code dir="ltr" className="bg-white border border-slate-200 px-3 py-1 rounded-lg font-mono text-slate-900 select-all">
              {info.pairingToken}
            </code>
          ) : (
            <span className="text-slate-400 font-bold">غير منشأ حالياً (محلي مغلق)</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {info.hasPairingToken && (
            <button
              type="button"
              onClick={async () => {
                await copyTextSafe(info.pairingToken);
                setCopied(true);
                notify('success', 'تم نسخ رمز الاقتران ✓');
                setTimeout(() => setCopied(false), 2000);
              }}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg font-bold cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'تم النسخ ✓' : 'نسخ الرمز'}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={handleRotate}
            className="inline-flex items-center gap-1 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 px-3 py-1.5 rounded-lg font-bold cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            {info.hasPairingToken ? 'تغيير الرمز' : 'إنشاء رمز اقتران'}
          </button>
          {info.hasPairingToken && (
            <button
              type="button"
              disabled={busy}
              onClick={handleRevoke}
              className="inline-flex items-center gap-1 bg-red-50 hover:bg-red-100 text-red-700 px-3 py-1.5 rounded-lg font-bold cursor-pointer disabled:opacity-50"
            >
              <ShieldOff className="w-3.5 h-3.5" />
              إلغاء الرمز فوراً
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
