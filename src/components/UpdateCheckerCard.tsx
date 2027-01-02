import React, { useState } from 'react';
import { Download, ShieldCheck, RefreshCw, CheckCircle2, AlertTriangle, ExternalLink } from 'lucide-react';
import {
  CURRENT_APP_VERSION,
  GITHUB_RELEASES_LATEST_URL,
  evaluateReleaseUpdate,
  parseSha256Sums,
  verifyDownloadedIntegrity,
  type UpdateCheckResult,
} from '../../shared/updater.mjs';
import { isNativeAndroid } from '../nativeWhatsApp';
import { useToast } from './ToastProvider';

export default function UpdateCheckerCard() {
  const { notify } = useToast();
  const onAndroid = isNativeAndroid();
  const isWindows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  const platform: 'android' | 'windows' = !onAndroid && isWindows ? 'windows' : 'android';

  const [checking, setChecking] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [checkErr, setCheckErr] = useState('');
  const [verifiedHash, setVerifiedHash] = useState('');

  async function handleCheckUpdates() {
    if (checking) return;
    setChecking(true);
    setCheckErr('');
    setVerifiedHash('');
    try {
      const res = await fetch(GITHUB_RELEASES_LATEST_URL, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) {
        throw new Error('تعذر الاتصال بخادم التحديثات حالياً — تحققي من الإنترنت وحاولي لاحقاً');
      }
      const json = await res.json();
      const evaluated = evaluateReleaseUpdate(json, CURRENT_APP_VERSION, platform);
      setResult(evaluated);
      if (evaluated.hasUpdate) {
        notify('info', `يتوفر إصدار جديد (${evaluated.latestVersion}) — يمكنك التحقق من سلامته وتثبيته بموافقتك`);
      } else {
        notify('success', `أنتِ تستخدمين أحدث إصدار رسمي (${CURRENT_APP_VERSION}) ✓`);
      }
    } catch (err: any) {
      setCheckErr(err?.message || 'تعذر التحقق من التحديثات حالياً');
    } finally {
      setChecking(false);
    }
  }

  async function handleVerifyAndDownload() {
    if (!result?.assetDownloadUrl || verifying) return;
    if (!confirm(`هل ترغبين بتنزيل التحديث الرسمي (${result.latestVersion}) والتحقق من بصمته الرقمية قبل التثبيت؟ لن يتم التثبيت إلا بموافقتك.`)) {
      return;
    }
    setVerifying(true);
    setCheckErr('');
    try {
      if (result.checksumUrl) {
        const [sumRes, binRes] = await Promise.all([
          fetch(result.checksumUrl),
          fetch(result.assetDownloadUrl),
        ]);
        if (!sumRes.ok || !binRes.ok) {
          throw new Error('تعذر تنزيل ملف التحقق أو ملف التحديث، يمكنكِ فتح صفحة الإصدار مباشرة أدناه.');
        }
        const sumsMap = parseSha256Sums(await sumRes.text());
        const expected = sumsMap[result.assetName || ''] || '';
        const buf = await binRes.arrayBuffer();
        const check = await verifyDownloadedIntegrity(buf, expected);
        if (!check.ok) {
          throw new Error('فشل التحقق من سلامة الملف (SHA-256 غير مطابق) — تم إيقاف التنزيل حمايةً لجهازك!');
        }
        setVerifiedHash(check.actual);
        const blob = new Blob([buf], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = result.assetName || (platform === 'windows' ? 'My-Smart-Store-Windows.exe' : 'My-Smart-Store.apk');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        notify('success', 'تم التحقق من سلامة ملف التحديث (SHA-256 مطابق 100%) وتجهيزه للتثبيت بموافقتك ✓');
      } else {
        window.open(result.htmlUrl || result.assetDownloadUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err: any) {
      setCheckErr(err?.message || 'تعذر التحقق من ملف التحديث');
      notify('error', err?.message || 'تعذر التحقق من ملف التحديث');
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-teal-100 text-teal-700 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-extrabold text-base text-slate-900">تحديثات التطبيق الرسمية (الإصدار الحالي {CURRENT_APP_VERSION})</h2>
            <p className="text-xs text-slate-500">
              تتحقق هذه الميزة من وجود إصدار أحدث وتفحص بصمة الملف (SHA-256) قبل التثبيت، ولا يُثبَّت أي تحديث إلا بموافقتك
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={checking}
          onClick={handleCheckUpdates}
          className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'جاري الفحص...' : 'التحقق من وجود تحديث'}
        </button>
      </div>

      {checkErr && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{checkErr}</span>
        </div>
      )}

      {result && !result.hasUpdate && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>تطبيقكِ محدّث على أحدث إصدار رسمي ({CURRENT_APP_VERSION}) ✓</span>
        </div>
      )}

      {result && result.hasUpdate && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-extrabold text-rose-900 text-sm">
              يتوفر إصدار رسمي جديد: {result.latestVersion}
            </div>
            {result.assetSize ? (
              <span className="text-slate-600 font-bold">
                الحجم: {(result.assetSize / (1024 * 1024)).toFixed(1)} MB
              </span>
            ) : null}
          </div>
          {result.releaseNotes && (
            <p className="text-slate-700 whitespace-pre-line bg-white/80 p-3 rounded-xl border border-rose-100">
              {result.releaseNotes}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={verifying}
              onClick={handleVerifyAndDownload}
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl font-extrabold cursor-pointer disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              {verifying ? 'جاري التنزيل والتحقق من SHA-256...' : `تنزيل والتحقق من سلامة ${result.assetName}`}
            </button>
            {result.htmlUrl && (
              <a
                href={result.htmlUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 bg-white border border-slate-200 text-slate-700 px-3 py-2 rounded-xl font-bold"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                صفحة الإصدار
              </a>
            )}
          </div>
          {verifiedHash && (
            <div className="text-[11px] font-mono text-emerald-800 break-all">
              SHA-256 ✓: {verifiedHash}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
