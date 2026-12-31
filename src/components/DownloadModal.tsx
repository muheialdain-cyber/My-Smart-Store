import React from 'react';
import { X, Smartphone, Monitor, Download, Zap, CheckCircle2 } from 'lucide-react';

export const ANDROID_APK_URL =
  'https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store.apk';
export const WINDOWS_EXE_URL =
  'https://github.com/muheialdain-cyber/My-Smart-Store/releases/latest/download/My-Smart-Store-Windows.exe';

interface Props {
  open: boolean;
  onClose: () => void;
  canInstallPwa: boolean;
  onInstallPwa: () => void;
}

export default function DownloadModal({ open, onClose, canInstallPwa, onInstallPwa }: Props) {
  if (!open) return null;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isAndroid = /Android/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isIos = /iPhone|iPad|iPod/i.test(ua);

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">تحميل تطبيق متجري الذكي</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              اختاري النسخة المناسبة لجهازك — تحميل وتثبيت مباشر بدون ملفات مضغوطة
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3">
          {/* Android Direct APK */}
          <a
            href={ANDROID_APK_URL}
            className={`block p-4 rounded-2xl border-2 transition ${
              isAndroid
                ? 'border-rose-500 bg-rose-50/60 shadow-sm'
                : 'border-slate-200 hover:border-rose-300 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                  <Smartphone className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold text-sm text-slate-900">تطبيق هواتف أندرويد (APK)</span>
                    {isAndroid && (
                      <span className="text-[10px] bg-rose-600 text-white px-2 py-0.5 rounded-full font-bold">
                        مناسب لجهازك
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    تثبيت مباشر على الجوال بضغطة زر مع كاميرا فرز الطلبيات
                  </p>
                </div>
              </div>
              <div className="bg-emerald-600 text-white px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 shrink-0">
                <Download className="w-4 h-4" />
                تحميل
              </div>
            </div>
          </a>

          {/* Windows Direct EXE */}
          <a
            href={WINDOWS_EXE_URL}
            className={`block p-4 rounded-2xl border-2 transition ${
              isWindows
                ? 'border-rose-500 bg-rose-50/60 shadow-sm'
                : 'border-slate-200 hover:border-rose-300 hover:bg-slate-50'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-slate-900 text-white flex items-center justify-center shrink-0">
                  <Monitor className="w-6 h-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-extrabold text-sm text-slate-900">تطبيق الكمبيوتر لويندوز (EXE)</span>
                    {isWindows && (
                      <span className="text-[10px] bg-rose-600 text-white px-2 py-0.5 rounded-full font-bold">
                        مناسب لجهازك
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    يشتغل مباشرة بنقرة مزدوجة مع ربط واتساب بـ QR وحفظ تلقائي للبيانات
                  </p>
                </div>
              </div>
              <div className="bg-slate-900 text-white px-3.5 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 shrink-0">
                <Download className="w-4 h-4" />
                تحميل
              </div>
            </div>
          </a>

          {/* Instant PWA Install */}
          {canInstallPwa && (
            <button
              onClick={() => {
                onInstallPwa();
                onClose();
              }}
              className="w-full text-right p-4 rounded-2xl border border-rose-200 bg-gradient-to-l from-rose-50 to-pink-50 hover:from-rose-100 transition cursor-pointer"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-rose-600 text-white flex items-center justify-center shrink-0">
                    <Zap className="w-6 h-6" />
                  </div>
                  <div>
                    <div className="font-extrabold text-sm text-rose-900">تثبيت فوري على الشاشة الرئيسية</div>
                    <p className="text-xs text-rose-700 mt-0.5">
                      يُثبّت التطبيق خلال ثانيتين بدون تنزيل ملفات كبيرة
                    </p>
                  </div>
                </div>
                <span className="bg-rose-600 text-white px-3.5 py-2 rounded-xl text-xs font-extrabold shrink-0">
                  تثبيت الآن
                </span>
              </div>
            </button>
          )}

          {isIos && (
            <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>
                <strong>لمستخدمي الآيفون:</strong> اضغطي على زر المشاركة (↑) أسفل متصفح Safari ثم اختاري{' '}
                <strong>«إضافة إلى الشاشة الرئيسية»</strong> ليظهر كتطبيق مستقل فوراً.
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
