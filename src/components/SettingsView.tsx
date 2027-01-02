import React, { useEffect, useRef, useState } from 'react';
import {
  QrCode,
  Wifi,
  WifiOff,
  Save,
  Trash2,
  CheckCircle2,
  RefreshCw,
  Smartphone,
  Copy,
  Check,
  Link2,
  ExternalLink,
  Download,
  Upload,
  Database,
  AlertTriangle,
  BatteryCharging,
  ShieldCheck,
  ArrowRightLeft,
} from 'lucide-react';
import { AutoBackupEntry, SettingsMap, WhatsAppStatus } from '../types';
import { apiFetch, getServerUrl, setServerUrl, isStaticPreviewMode, copyTextSafe, fmtSar, fmtYer } from '../api';
import {
  isNativeAndroid,
  openInstalledWhatsApp,
  checkNativeBatteryOptimization,
  requestNativeIgnoreBatteryOptimization,
} from '../nativeWhatsApp';
import { shareOrDownloadFile } from '../storage/phoneSqlite';

interface Props {
  onGlobalRefresh: () => void;
  onOpenMigrationWizard?: () => void;
}

export default function SettingsView({ onGlobalRefresh, onOpenMigrationWizard }: Props) {
  const [settings, setSettings] = useState<SettingsMap | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [wa, setWa] = useState<WhatsAppStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [waBusy, setWaBusy] = useState(false);
  const [waErr, setWaErr] = useState('');

  const onAndroid = isNativeAndroid();
  const [batteryExempt, setBatteryExempt] = useState<boolean>(true);

  const [linkMethod, setLinkMethod] = useState<'phone' | 'qr'>('phone');
  const [pairingPhone, setPairingPhone] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLan, setCopiedLan] = useState(false);

  const [serverInput, setServerInput] = useState(getServerUrl());
  const [serverMsg, setServerMsg] = useState('');
  const [showServerConfig, setShowServerConfig] = useState(Boolean(getServerUrl()));

  // Backup & Restore state
  const backupFileRef = useRef<HTMLInputElement | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');
  const [backupErr, setBackupErr] = useState('');
  const [restorePayload, setRestorePayload] = useState<any>(null);
  const [restorePreview, setRestorePreview] = useState<any>(null);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [restoreSettings, setRestoreSettings] = useState(true);
  const [autoBackups, setAutoBackups] = useState<AutoBackupEntry[]>([]);
  const [lastExternalExportAt, setLastExternalExportAt] = useState('');

  async function loadAll(preserveDirtyForm = false) {
    const [s, w, ab] = await Promise.all([
      apiFetch<SettingsMap>('/api/settings'),
      apiFetch<WhatsAppStatus>('/api/whatsapp/status'),
      apiFetch<{ backups?: AutoBackupEntry[]; lastExternalExportAt?: string }>('/api/backup/auto-list').catch(() => ({
        backups: [],
        lastExternalExportAt: '',
      })),
    ]);
    if (!preserveDirtyForm || !isDirty) {
      setSettings(s);
    }
    setWa(w);
    if (w.status === 'connected') {
      setWaErr('');
    }
    setAutoBackups(ab?.backups || []);
    if (ab?.lastExternalExportAt) setLastExternalExportAt(ab.lastExternalExportAt);

    if (onAndroid) {
      checkNativeBatteryOptimization().then(setBatteryExempt).catch(() => {});
    }
  }

  useEffect(() => {
    loadAll(false);
    const onFocus = () => {
      loadAll(true).catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [isDirty]);

  // Continuous status polling so connection drops/recovery always reflect live
  useEffect(() => {
    const pollMs =
      wa && ['connecting', 'reconnecting', 'qr_ready', 'pairing_code_ready'].includes(wa.status) ? 2500 : 6000;
    const t = setInterval(async () => {
      try {
        const w = await apiFetch<WhatsAppStatus>('/api/whatsapp/status');
        setWa(w);
        if (w.status === 'connected') {
          setWaErr('');
          onGlobalRefresh();
        }
      } catch {
        // ignore transient poll error
      }
    }, pollMs);
    return () => clearInterval(t);
  }, [wa?.status]);

  function updateField<K extends keyof SettingsMap>(key: K, value: SettingsMap[K]) {
    if (!settings) return;
    setIsDirty(true);
    setSettings({ ...settings, [key]: value });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setSavedMsg('');
    try {
      const updated = await apiFetch<SettingsMap>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(updated);
      setIsDirty(false);
      setSavedMsg('تم حفظ الإعدادات بنجاح ✓');
      onGlobalRefresh();
      setTimeout(() => setSavedMsg(''), 3500);
    } finally {
      setSaving(false);
    }
  }

  // P1-A5: Primary reconnect action preserving existing saved WhatsApp session!
  async function handleWaReconnect() {
    setWaErr('');
    setWaBusy(true);
    try {
      const w = await apiFetch<WhatsAppStatus>('/api/whatsapp/reconnect', {
        method: 'POST',
        body: '{}',
      });
      setWa(w);
      onGlobalRefresh();
    } catch (err: any) {
      setWaErr(err.message || 'تعذر إعادة الاتصال بالجلسة المحفوظة');
    } finally {
      setWaBusy(false);
    }
  }

  async function handleRequestPairingCode(e: React.FormEvent, forceReplace = false) {
    e.preventDefault();
    setWaErr('');
    const digits = pairingPhone.replace(/\D+/g, '');
    if (digits.length < 9) {
      setWaErr('يرجى إدخال رقم واتساب الأعمال كاملاً مع رمز الدولة بدون علامة + (مثلاً: 967771234567)');
      return;
    }
    let replaceSession = forceReplace;
    if (!replaceSession && wa?.hasSession) {
      const ok = confirm(
        'توجد جلسة واتساب محفوظة بالفعل في التطبيق. هل تريدين حذف الجلسة السابقة وربط رقم جديد؟ (للاستمرار بالرقم السابق بدون كود جديد اضغطي إلغاء ثم اختاري «إعادة الاتصال»)'
      );
      if (!ok) return;
      replaceSession = true;
    }
    setWaBusy(true);
    try {
      const w = await apiFetch<WhatsAppStatus>('/api/whatsapp/pairing-code', {
        method: 'POST',
        body: JSON.stringify({ phone: digits, replaceSession }),
      });
      setWa(w);
      if (isStaticPreviewMode && !onAndroid && !getServerUrl()) {
        setShowServerConfig(true);
      }
      onGlobalRefresh();
    } catch (err: any) {
      setWaErr(err.message || 'تعذر إصدار كود الربط');
    } finally {
      setWaBusy(false);
    }
  }

  async function handleWaConnectQr() {
    setWaErr('');
    let replaceSession = false;
    if (wa?.hasSession) {
      const ok = confirm('توجد جلسة محفوظة بالفعل. هل ترغبين بمسحها وتوليد رمز QR لربط جديد؟');
      if (!ok) return;
      replaceSession = true;
    }
    setWaBusy(true);
    try {
      const w = await apiFetch<WhatsAppStatus>('/api/whatsapp/connect', {
        method: 'POST',
        body: JSON.stringify({ replaceSession }),
      });
      setWa(w);
      if (isStaticPreviewMode && !onAndroid && !getServerUrl()) {
        setShowServerConfig(true);
      }
      onGlobalRefresh();
    } catch (err: any) {
      setWaErr(err.message || 'تعذر بدء الاتصال');
    } finally {
      setWaBusy(false);
    }
  }

  async function handleWaDisconnect(clearAuth = false) {
    if (
      clearAuth &&
      !confirm('سيتم تسجيل الخروج من جلسة واتساب الحالية وحذف الربط لتغيير الرقم. هل أنتِ متأكدة؟')
    ) {
      return;
    }
    setWaErr('');
    setWaBusy(true);
    try {
      const w = await apiFetch<WhatsAppStatus>('/api/whatsapp/disconnect', {
        method: 'POST',
        body: JSON.stringify({ clearAuth }),
      });
      setWa(w);
      onGlobalRefresh();
    } finally {
      setWaBusy(false);
    }
  }

  async function handleOpenBatteryExemption() {
    await requestNativeIgnoreBatteryOptimization();
    setTimeout(() => {
      checkNativeBatteryOptimization().then(setBatteryExempt).catch(() => {});
    }, 1500);
  }

  async function handleSaveServerUrl(e: React.FormEvent) {
    e.preventDefault();
    setServerMsg('');
    setServerUrl(serverInput);
    try {
      await loadAll(false);
      onGlobalRefresh();
      setServerMsg(
        serverInput.trim()
          ? 'تم الاتصال بخادم المتجر بنجاح ✓'
          : 'تم التبديل للعمل المستقل على الهاتف.'
      );
    } catch (err: any) {
      setServerUrl('');
      setServerMsg(err.message || 'تعذر الاتصال بالرابط، تأكد من صحته وتشغيل المتجر عليه.');
    }
  }

  async function handleResetStore() {
    if (!confirm('هل تريد مسح جميع بيانات الزبائن والطلبات والبدء من الصفر؟ يُنصح بتصدير نسخة احتياطية أولاً.')) return;
    await apiFetch('/api/store/reset', { method: 'POST' });
    setSavedMsg('تمت إعادة ضبط بيانات المتجر بنجاح ✓');
    onGlobalRefresh();
  }

  async function handleExportBackup() {
    setBackupBusy(true);
    setBackupErr('');
    setBackupMsg('');
    try {
      const backup = await apiFetch<any>('/api/backup/export');
      const dateTag = new Date().toISOString().slice(0, 10);
      const fileName = `my-smart-store-backup-${dateTag}.json`;
      const jsonText = JSON.stringify(backup, null, 2);

      await shareOrDownloadFile({
        fileName,
        content: jsonText,
        mimeType: 'application/json;charset=utf-8',
        title: 'نسخة احتياطية - متجري الذكي',
      });

      const c = backup?.counts || {};
      setLastExternalExportAt(new Date().toISOString());
      setBackupMsg(
        `تم تجهيز وحفظ النسخة الاحتياطية بنجاح ✓ (${c.customers || 0} زبونة/جهة، ${c.messages || 0} رسالة، ${c.order_items || 0} طلب، ${c.mediaFiles || 0} صور). احفظي الملف في مكان خارجي آمن.`
      );
    } catch (err: any) {
      if (err?.name === 'AbortError' || /cancel/i.test(String(err?.message || ''))) return;
      setBackupErr(err.message || 'تعذر تصدير النسخة الاحتياطية');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleSelectBackupFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupBusy(true);
    setBackupErr('');
    setBackupMsg('');
    setRestorePreview(null);
    setRestorePayload(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const preview = await apiFetch<any>('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: parsed, previewOnly: true }),
      });
      setRestorePayload(parsed);
      setRestorePreview(preview);
    } catch (err: any) {
      setBackupErr(err.message || 'ملف النسخة الاحتياطية غير صالح');
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleConfirmRestore() {
    if (!restorePayload) return;
    if (
      restoreMode === 'replace' &&
      !confirm('سيتم أخذ نسخة احتياطية تلقائية من بياناتك الحالية أولاً ثم استبدالها بمحتوى الملف المختار. هل تريدين المتابعة؟')
    ) {
      return;
    }
    setBackupBusy(true);
    setBackupErr('');
    setBackupMsg('');
    try {
      const res = await apiFetch<any>('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({
          backup: restorePayload,
          mode: restoreMode,
          restoreSettings,
        }),
      });
      const st = res?.stats || {};
      setRestorePayload(null);
      setRestorePreview(null);
      setIsDirty(false);
      setBackupMsg(
        `تمت الاستعادة بنجاح (${restoreMode === 'merge' ? 'دمج آمن' : 'استبدال كامل'}) ✓ — تم حفظ نسخة أمان من الوضع السابق تلقائياً، واستعادة ${st.customers || 0} جهة اتصال، ${st.order_items || 0} طلب، ${st.messages || 0} رسالة.`
      );
      await loadAll(false);
      onGlobalRefresh();
    } catch (err: any) {
      setBackupErr(err.message || 'فشل استعادة النسخة الاحتياطية');
    } finally {
      setBackupBusy(false);
    }
  }

  if (!settings || !wa) return <div className="p-8 text-center text-slate-400">جاري تحميل الإعدادات...</div>;

  const statusTextAr = (() => {
    switch (wa.status) {
      case 'connected':
        return `متصل بنجاح (${wa.phoneInfo?.name || wa.phoneInfo?.id || 'واتساب الأعمال'})`;
      case 'reconnecting':
        return 'يعيد الاتصال تلقائياً بالجلسة المحفوظة...';
      case 'connecting':
        return 'جاري الاتصال بخوادم واتساب...';
      case 'pairing_code_ready':
        return 'كود الربط جاهز — انسخيه وأدخليه في واتساب الأعمال';
      case 'qr_ready':
        return 'بانتظار مسح رمز الربط من واتساب الأعمال';
      case 'needs_relink':
        return 'يحتاج ربطاً جديداً (انتهت الجلسة من تطبيق واتساب)';
      case 'banned_temp':
        return 'محظور مؤقتاً من واتساب — انتظري قليلاً ثم أعيدي الاتصال';
      case 'outdated':
        return 'التطبيق قديم ويحتاج تحديثاً لإتمام الربط';
      default:
        return wa.hasSession ? 'غير متصل (توجد جلسة محفوظة جاهزة لإعادة الاتصال)' : 'غير متصل';
    }
  })();

  const needsExternalBackupReminder =
    !lastExternalExportAt || Date.now() - new Date(lastExternalExportAt).getTime() > 3 * 24 * 60 * 60 * 1000;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">إعدادات المتجر وربط واتساب</h1>
          <p className="text-xs text-slate-500">
            إدارة اتصال واتساب المستقر، أسعار الصرف والعمولة، واستثناء البطارية والنسخ الاحتياطي الآمن
          </p>
        </div>

        {onOpenMigrationWizard && (
          <button
            type="button"
            onClick={onOpenMigrationWizard}
            className="inline-flex items-center gap-1.5 bg-teal-50 hover:bg-teal-100 text-teal-900 border border-teal-200 px-3.5 py-2 rounded-xl text-xs font-extrabold cursor-pointer"
          >
            <ArrowRightLeft className="w-4 h-4 text-teal-700" />
            نقل البيانات من النسخة القديمة
          </button>
        )}
      </div>

      {/* WhatsApp Connection Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div
              className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                wa.status === 'connected'
                  ? 'bg-emerald-100 text-emerald-700'
                  : wa.status === 'reconnecting' || wa.status === 'connecting'
                  ? 'bg-amber-100 text-amber-700'
                  : 'bg-rose-100 text-rose-600'
              }`}
            >
              {wa.status === 'connected' ? <Wifi className="w-6 h-6" /> : <Smartphone className="w-6 h-6" />}
            </div>
            <div>
              <h2 className="font-extrabold text-base text-slate-900">ربط واتساب الأعمال</h2>
              <p className="text-xs text-slate-500">
                الحالة:{' '}
                <strong
                  className={
                    wa.status === 'connected'
                      ? 'text-emerald-600'
                      : ['pairing_code_ready', 'qr_ready', 'connecting', 'reconnecting'].includes(wa.status)
                      ? 'text-amber-600'
                      : ['needs_relink', 'banned_temp', 'outdated'].includes(wa.status)
                      ? 'text-red-600'
                      : 'text-slate-700'
                  }
                >
                  {statusTextAr}
                </strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {/* P1-A5: Reconnect is the FIRST primary button whenever a saved session exists and not connected */}
            {wa.status !== 'connected' && wa.hasSession && (
              <button
                type="button"
                disabled={waBusy}
                onClick={handleWaReconnect}
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 rounded-xl text-xs font-extrabold shadow-xs cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${waBusy ? 'animate-spin' : ''}`} />
                إعادة الاتصال
              </button>
            )}

            {wa.status !== 'disconnected' && (
              <button
                type="button"
                disabled={waBusy}
                onClick={() => handleWaDisconnect(false)}
                className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <WifiOff className="w-4 h-4" />
                فصل مؤقت
              </button>
            )}

            {(wa.status !== 'disconnected' || wa.hasSession) && (
              <button
                type="button"
                disabled={waBusy}
                onClick={() => handleWaDisconnect(true)}
                className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-700 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                تغيير الرقم
              </button>
            )}
          </div>
        </div>

        {/* Saved Session Quick Reconnect Banner */}
        {wa.status !== 'connected' && wa.hasSession && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-emerald-950 space-y-0.5">
              <div className="font-extrabold">جلسة واتساب محفوظة وجاهزة!</div>
              <div className="text-emerald-800">
                اضغطي «إعادة الاتصال» لاستئناف العمل فوراً دون الحاجة لإصدار كود ربط جديد.
              </div>
            </div>
            <button
              type="button"
              disabled={waBusy}
              onClick={handleWaReconnect}
              className="bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
            >
              {waBusy ? 'جاري إعادة الاتصال...' : 'إعادة الاتصال الآن'}
            </button>
          </div>
        )}

        {/* Link Method Switcher (Phone 8-Char Code vs QR Code) */}
        {wa.status !== 'connected' && (
          <>
            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setLinkMethod('phone');
                  setWaErr('');
                }}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  linkMethod === 'phone' ? 'bg-white text-rose-600 shadow-xs' : 'text-slate-600'
                }`}
              >
                <Smartphone className="w-4 h-4 shrink-0" />
                <span>الربط برقم الهاتف (كود 8 رموز)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setLinkMethod('qr');
                  setWaErr('');
                }}
                className={`flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  linkMethod === 'qr' ? 'bg-white text-rose-600 shadow-xs' : 'text-slate-600'
                }`}
              >
                <QrCode className="w-4 h-4 shrink-0" />
                <span>رمز الربط المصوّر (جهاز آخر)</span>
              </button>
            </div>

            {linkMethod === 'phone' ? (
              <div className="space-y-4">
                <form onSubmit={(e) => handleRequestPairingCode(e, false)} className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    type="tel"
                    dir="ltr"
                    placeholder="967771234567"
                    value={pairingPhone}
                    onChange={(e) => setPairingPhone(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-200 px-4 py-3 text-sm font-mono text-left focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={waBusy}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-3 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    <Smartphone className="w-4 h-4" />
                    {waBusy ? 'جاري الاتصال وإصدار الكود...' : 'إصدار كود الربط (8 رموز)'}
                  </button>
                </form>

                {wa.pairingCode && (
                  <div className="p-5 rounded-2xl bg-emerald-50 border-2 border-emerald-300 text-center space-y-3">
                    <div className="text-xs font-bold text-emerald-800">
                      كود الربط الخاص بك (انسخيه وأدخليه في واتساب الأعمال):
                    </div>
                    <div
                      dir="ltr"
                      className="text-3xl sm:text-4xl font-black tracking-[0.25em] text-emerald-950 font-mono bg-white py-3 px-4 rounded-xl border border-emerald-200 select-all"
                    >
                      {wa.pairingCode}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          await copyTextSafe(wa.pairingCode!.replace(/-/g, ''));
                          setCopiedCode(true);
                          setTimeout(() => setCopiedCode(false), 3000);
                          if (onAndroid) {
                            await openInstalledWhatsApp();
                          }
                        }}
                        className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer"
                      >
                        {copiedCode ? <Check className="w-4 h-4" /> : <ExternalLink className="w-4 h-4" />}
                        {copiedCode
                          ? 'تم النسخ ✓ جاري فتح واتساب...'
                          : onAndroid
                          ? 'نسخ الكود وفتح واتساب الآن'
                          : 'نسخ كود الربط'}
                      </button>
                      {onAndroid && (
                        <button
                          type="button"
                          onClick={async () => {
                            await copyTextSafe(wa.pairingCode!.replace(/-/g, ''));
                            setCopiedCode(true);
                            setTimeout(() => setCopiedCode(false), 2000);
                          }}
                          className="inline-flex items-center gap-1.5 bg-white border border-emerald-300 text-emerald-800 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
                        >
                          <Copy className="w-4 h-4" />
                          نسخ فقط
                        </button>
                      )}
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      ملاحظة: سيصلك أيضاً إشعار مباشر من واتساب على هاتفك لتسهيل إدخال الكود فوراً.
                    </div>
                  </div>
                )}

                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-1.5 text-xs text-slate-700 leading-relaxed">
                  <div className="font-extrabold text-slate-900">طريقة الربط على نفس الهاتف بدون كاميرا:</div>
                  <ol className="list-decimal list-inside space-y-1">
                    <li>أدخلي رقم واتساب الأعمال مع رمز الدولة بدون علامة + (مثلاً <code>96777...</code> أو <code>9665...</code>) واضغطي <strong>إصدار كود الربط</strong>.</li>
                    <li>اضغطي <strong>نسخ الكود وفتح واتساب الآن</strong>.</li>
                    <li>في <strong>واتساب الأعمال</strong> افتحي القائمة (⋮) ← <strong>الأجهزة المرتبطة</strong> ← <strong>ربط جهاز</strong> ← <strong>«الربط برقم الهاتف بدلاً من ذلك»</strong>.</li>
                    <li>ألصقي الكود وسيكتمل الربط خلال ثوانٍ.</li>
                  </ol>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <button
                  disabled={waBusy}
                  onClick={handleWaConnectQr}
                  className="w-full sm:w-auto flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  <QrCode className="w-4 h-4" />
                  {waBusy ? 'جاري توليد رمز الربط...' : 'توليد رمز الربط للمسح من جهاز آخر'}
                </button>

                {wa.qrDataUrl && (
                  <div className="flex flex-col md:flex-row items-center gap-6 p-5 bg-slate-50 rounded-2xl border border-slate-200">
                    <img src={wa.qrDataUrl} alt="رمز ربط واتساب" className="w-52 h-52 rounded-2xl border-4 border-white shadow-md" />
                    <div className="space-y-2 text-sm text-slate-700">
                      <div className="font-extrabold text-slate-900 text-base">خطوات الربط من جهاز آخر:</div>
                      <ol className="list-decimal list-inside space-y-1.5 text-xs leading-relaxed">
                        <li>افتحي تطبيق <strong>واتساب الأعمال</strong> على هاتفك.</li>
                        <li>اضغطي على النقاط الثلاث (⋮) ← <strong>الأجهزة المرتبطة</strong> ← <strong>ربط جهاز</strong>.</li>
                        <li>امسحي الرمز الظاهر أمامك.</li>
                      </ol>
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {(waErr || (wa.status !== 'connected' && wa.lastError)) && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold leading-relaxed">
            {waErr || wa.lastError}
          </div>
        )}

        {isStaticPreviewMode && !onAndroid && !getServerUrl() && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs leading-relaxed">
            <strong>الإرسال المباشر عبر واتساب يعمل فوراً:</strong> يمكنك إرسال الفواتير والتسعير وإشعارات الوصول بضغطة زر، وللربط المباشر والرد التلقائي استخدمي تطبيق الأندرويد أو نسخة الكمبيوتر.
          </div>
        )}

        {!isStaticPreviewMode && wa.lanUrls && wa.lanUrls.length > 0 && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-700">
              <strong>رابط ربط تطبيق الجوال على نفس الواي فاي:</strong>{' '}
              <code dir="ltr" className="bg-white px-2 py-0.5 rounded border border-slate-200 font-mono text-slate-900">
                {wa.lanUrls[0]}
              </code>
            </div>
            <button
              type="button"
              onClick={async () => {
                await copyTextSafe(wa.lanUrls![0]);
                setCopiedLan(true);
                setTimeout(() => setCopiedLan(false), 2000);
              }}
              className="inline-flex items-center gap-1 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg font-bold cursor-pointer"
            >
              {copiedLan ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedLan ? 'تم النسخ ✓' : 'نسخ الرابط'}
            </button>
          </div>
        )}

        {(isStaticPreviewMode || Boolean(getServerUrl())) && (
          <div className="pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowServerConfig(!showServerConfig)}
              className="flex items-center gap-1.5 text-xs font-bold text-rose-600 hover:underline cursor-pointer"
            >
              <Link2 className="w-4 h-4" />
              <span>
                {getServerUrl()
                  ? `متصل بخادم المتجر (${getServerUrl()}) — تعديل الرابط`
                  : 'ربط الهاتف بكمبيوتر المتجر على الشبكة المحلية (اختياري)'}
              </span>
            </button>

            {showServerConfig && (
              <form onSubmit={handleSaveServerUrl} className="mt-3 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  أدخلي عنوان جهاز الكمبيوتر على نفس شبكة الواي فاي إذا رغبتِ بمزامنة الهاتف مع الكمبيوتر مباشرة:
                </p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    dir="ltr"
                    type="url"
                    placeholder="http://192.168.1.5:3456"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                    className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-mono text-left"
                  />
                  <button
                    type="submit"
                    className="bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
                  >
                    حفظ والاتصال
                  </button>
                </div>
                {serverMsg && <div className="text-xs font-bold text-emerald-700">{serverMsg}</div>}
              </form>
            )}
          </div>
        )}
      </div>

      {/* P1-B5: Arabic Battery Optimization Exemption Guide & Direct Button */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                batteryExempt ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
              }`}
            >
              <BatteryCharging className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-extrabold text-base text-slate-900">بقاء اتصال واتساب نشطاً في الخلفية (البطارية)</h2>
              <p className="text-xs text-slate-500">
                {onAndroid
                  ? batteryExempt
                    ? 'التطبيق مستثنى من قيود البطارية ويعمل في الخلفية باستقرار ✓'
                    : 'يُنصح باستثناء التطبيق من توفير البطارية حتى لا يوقف نظام الهاتف استقبال الرسائل عند قفل الشاشة'
                  : 'إرشادات مهمة لهواتف أندرويد لضمان عدم توقف استقبال رسائل الزبونات في الخلفية'}
              </p>
            </div>
          </div>

          {onAndroid && (
            <button
              type="button"
              onClick={handleOpenBatteryExemption}
              className={`px-4 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer ${
                batteryExempt
                  ? 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                  : 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs'
              }`}
            >
              {batteryExempt ? 'مراجعة إعداد البطارية' : 'استثناء التطبيق من توفير البطارية الآن'}
            </button>
          )}
        </div>

        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs text-slate-700 space-y-1 leading-relaxed">
          <div className="font-extrabold text-slate-900">خطوات سريعة على هاتفك لضمان عدم انقطاع الاتصال:</div>
          <ol className="list-decimal list-inside space-y-0.5">
            <li>اضغطي زر <strong>«استثناء التطبيق من توفير البطارية»</strong> أعلاه واختاري <strong>«السماح»</strong> أو <strong>«بدون قيود»</strong>.</li>
            <li>في بعض الهواتف (شاومي، سامسونج، تكنو، إنفينكس): افتحي معلومات التطبيق ← البطارية ← فعّلي <strong>«التشغيل التلقائي في الخلفية»</strong>.</li>
          </ol>
        </div>
      </div>

      {/* Main Store & Pricing Settings Form */}
      <form onSubmit={handleSave} className="space-y-6">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-extrabold text-base text-slate-900">إعدادات العملات (الريال السعودي واليمني) والتسعير</h2>
            {isDirty && (
              <span className="text-[11px] font-bold bg-amber-100 text-amber-800 px-2.5 py-0.5 rounded-full">
                تعديلات غير محفوظة
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">اسم المتجر (يظهر في الفواتير والردود)</label>
              <input
                value={settings.store_name}
                onChange={(e) => updateField('store_name', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-rose-700 mb-1">سعر الصرف: 1 ريال سعودي = كم ريال يمني؟</label>
              <input
                type="number"
                step="0.5"
                value={settings.sar_to_yer_rate}
                onChange={(e) => updateField('sar_to_yer_rate', e.target.value)}
                className="w-full rounded-xl border-2 border-rose-200 bg-rose-50/30 px-3 py-2 text-sm font-extrabold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">سعر الصرف: 1 دولار = كم ريال سعودي؟</label>
              <input
                type="number"
                step="0.01"
                value={settings.usd_to_sar_rate}
                onChange={(e) => updateField('usd_to_sar_rate', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">نوع العمولة على السعر الأحمر لشي إن</label>
              <select
                value={settings.shein_commission_type}
                onChange={(e) => updateField('shein_commission_type', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="percent">نسبة مئوية (%)</option>
                <option value="fixed">مبلغ ثابت لكل قطعة (ر.س)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">
                قيمة العمولة ({settings.shein_commission_type === 'percent' ? '%' : 'ريال سعودي'})
              </label>
              <input
                type="number"
                step="0.5"
                value={settings.shein_commission_value}
                onChange={(e) => updateField('shein_commission_value', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">تكلفة الشحن المضافة لكل قطعة (ر.س)</label>
              <input
                type="number"
                step="0.5"
                value={settings.shein_shipping_per_item_sar}
                onChange={(e) => updateField('shein_shipping_per_item_sar', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">معاملة الشحن المحصّل من الزبونة</label>
              <select
                value={settings.include_shipping_in_profit || '0'}
                onChange={(e) => updateField('include_shipping_in_profit', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="0">عرض الشحن منفصلاً (لا يُحسب ربحاً)</option>
                <option value="1">احتساب الشحن ضمن صافي الربح</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">تقريب السعر اليمني لأقرب</label>
              <select
                value={settings.round_yer_to}
                onChange={(e) => updateField('round_yer_to', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="1">بدون تقريب</option>
                <option value="50">أقرب 50 ريال يمني</option>
                <option value="100">أقرب 100 ريال يمني</option>
                <option value="500">أقرب 500 ريال يمني</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">عملة العرض في الردود والفواتير</label>
              <select
                value={settings.default_display_currency}
                onChange={(e) => updateField('default_display_currency', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
              >
                <option value="BOTH">العملتان معاً (سعودي + يمني)</option>
                <option value="YER">ريال يمني فقط</option>
                <option value="SAR">ريال سعودي فقط</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">وضع الرد التلقائي</label>
              <select
                value={settings.bot_mode}
                onChange={(e) => updateField('bot_mode', e.target.value as SettingsMap['bot_mode'])}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold"
              >
                <option value="approve">مراجعة الرد قبل الإرسال</option>
                <option value="auto">رد تلقائي فوري</option>
                <option value="manual">إيقاف الرد التلقائي</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-600 mb-1">
                مفتاح القراءة الذكية لصور المنتجات (اختياري — يبقى سرياً على جهازك ولا يُصدَّر في النسخ الاحتياطية)
              </label>
              <input
                type="password"
                dir="ltr"
                placeholder="اتركيه فارغاً أو ألصقي مفتاح القراءة الذكية للصور..."
                value={settings.gemini_api_key || ''}
                onChange={(e) => updateField('gemini_api_key', e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm font-mono text-left"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">رسالة الترحيب التلقائية للزبونات الجدد</label>
            <textarea
              rows={2}
              value={settings.bot_greeting}
              onChange={(e) => updateField('bot_greeting', e.target.value)}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
            />
          </div>
        </div>

        {savedMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5" />
            {savedMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-6 py-3 rounded-xl font-extrabold text-sm shadow-sm cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'جاري الحفظ...' : 'حفظ الإعدادات'}
          </button>

          <button
            type="button"
            onClick={handleResetStore}
            className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-700 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            إعادة ضبط بيانات المتجر
          </button>
        </div>
      </form>

      {/* P1-F1..F3: Full Backup, Pre-Restore Summary & 7-Day Daily Auto-Backups */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-extrabold text-base text-slate-900">النسخ الاحتياطي الآمن والاستعادة</h2>
              <p className="text-xs text-slate-500">
                تصدير ملف واحد يشمل الزبونات والطلبات والدفعات والكتالوج والمحادثات والصور والإعدادات (دون تضمين جلسة واتساب أو المفاتيح السرية).
              </p>
            </div>
          </div>
        </div>

        {needsExternalBackupReminder && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <div className="flex items-center gap-2 font-bold">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>تذكير مهم: يُحفظ نسخ يومي تلقائي داخل الهاتف، لكن يُنصح بحفظ نسخة خارجية (في ملفاتك أو سحابتك) لضمان أمان بياناتك لو تعطل الهاتف.</span>
            </div>
          </div>
        )}

        <input
          ref={backupFileRef}
          type="file"
          accept=".json,application/json"
          onChange={handleSelectBackupFile}
          className="hidden"
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={backupBusy}
            onClick={handleExportBackup}
            className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-2.5 rounded-xl font-bold text-sm shadow-sm cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            {backupBusy ? 'جاري التجهيز...' : 'حفظ ومشاركة نسخة احتياطية كاملة (.json)'}
          </button>

          <button
            type="button"
            disabled={backupBusy}
            onClick={() => backupFileRef.current?.click()}
            className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-800 px-5 py-2.5 rounded-xl font-bold text-sm cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            فحص واستعادة ملف نسخة احتياطية
          </button>
        </div>

        {restorePreview && (
          <div className="rounded-2xl border-2 border-indigo-300 bg-indigo-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-extrabold text-indigo-950">ملخص فحص الملف قبل الاستعادة</div>
              {restorePreview.exportedAt && (
                <span className="text-[11px] font-bold text-indigo-700">
                  تاريخ النسخة: {new Date(restorePreview.exportedAt).toLocaleString('ar-YE')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الزبونات والجهات</span>
                <strong className="text-slate-900">{restorePreview.counts?.customers || 0}</strong>
              </div>
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الطلبات</span>
                <strong className="text-slate-900">{restorePreview.counts?.order_items || 0}</strong>
              </div>
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الدفعات المالية</span>
                <strong className="text-slate-900">{restorePreview.counts?.payments || 0}</strong>
              </div>
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الرسائل</span>
                <strong className="text-slate-900">{restorePreview.counts?.messages || 0}</strong>
              </div>
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الكتالوج</span>
                <strong className="text-slate-900">{restorePreview.counts?.catalog_items || 0}</strong>
              </div>
              <div className="bg-white rounded-xl p-2.5 border border-indigo-100">
                <span className="text-slate-500 block">الصور والوسائط</span>
                <strong className="text-slate-900">{restorePreview.counts?.mediaFiles || 0}</strong>
              </div>
            </div>

            {restorePreview.totals && (
              <div className="p-3 rounded-xl bg-white border border-indigo-200 text-xs font-bold text-slate-800 flex flex-wrap gap-4">
                <span>إجمالي المبيعات: {fmtSar(restorePreview.totals.totalSellSar)} ({fmtYer(restorePreview.totals.totalSellYer)})</span>
                <span className="text-emerald-700">المدفوع: {fmtSar(restorePreview.totals.totalPaidSar)}</span>
                <span className="text-rose-700">المتبقي: {fmtSar(restorePreview.totals.totalRemainingSar)} ({fmtYer(restorePreview.totals.totalRemainingYer)})</span>
              </div>
            )}

            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2 font-bold">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>حماية تلقائية: سيأخذ التطبيق نسخة احتياطية كاملة من بياناتك الحالية تلقائياً قبل بدء الاستعادة.</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setRestoreMode('merge')}
                className={`text-right p-3 rounded-xl border text-xs cursor-pointer transition ${
                  restoreMode === 'merge'
                    ? 'bg-white border-indigo-500 ring-2 ring-indigo-200 text-indigo-950 font-bold'
                    : 'bg-white/60 border-slate-200 text-slate-600'
                }`}
              >
                <div className="font-extrabold">دمج آمن مع البيانات الحالية</div>
                <div className="text-[11px] font-normal text-slate-500 mt-0.5">يضيف السجلات غير الموجودة دون حذف أي بيانات حالية</div>
              </button>

              <button
                type="button"
                onClick={() => setRestoreMode('replace')}
                className={`text-right p-3 rounded-xl border text-xs cursor-pointer transition ${
                  restoreMode === 'replace'
                    ? 'bg-white border-rose-500 ring-2 ring-rose-200 text-rose-950 font-bold'
                    : 'bg-white/60 border-slate-200 text-slate-600'
                }`}
              >
                <div className="font-extrabold flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                  استبدال كامل للبيانات
                </div>
                <div className="text-[11px] font-normal text-slate-500 mt-0.5">يعيد بناء المتجر مطابقاً تماماً لملف النسخة الاحتياطية</div>
              </button>
            </div>

            <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={restoreSettings}
                onChange={(e) => setRestoreSettings(e.target.checked)}
                className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              استعادة إعدادات الأسعار والعملة واسم المتجر أيضاً
            </label>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={backupBusy}
                onClick={handleConfirmRestore}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {backupBusy ? 'جاري الاستعادة...' : 'تأكيد الاستعادة الآن'}
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={() => {
                  setRestorePayload(null);
                  setRestorePreview(null);
                }}
                className="bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
            </div>
          </div>
        )}

        {autoBackups.length > 0 && (
          <div className="pt-3 border-t border-slate-100 space-y-2">
            <div className="text-xs font-extrabold text-slate-800">
              النسخ التلقائية المحفوظة داخل الجهاز (يُحتفظ بآخر 7 نسخ يومية تلقائياً):
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {autoBackups.slice(0, 7).map((ab) => (
                <div
                  key={ab.id}
                  className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-[11px]"
                >
                  <div>
                    <div className="font-bold text-slate-800">
                      {ab.kind === 'daily' ? `نسخة يومية (${ab.id.replace('daily-', '')})` : 'نسخة أمان قبل الاستعادة'}
                    </div>
                    <div className="text-slate-500">
                      {ab.counts?.customers || 0} زبونة • {ab.counts?.order_items || 0} طلب • {ab.counts?.payments || 0} دفعة
                    </div>
                  </div>
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                </div>
              ))}
            </div>
          </div>
        )}

        {backupMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{backupMsg}</span>
          </div>
        )}
        {backupErr && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {backupErr}
          </div>
        )}
      </div>
    </div>
  );
}
