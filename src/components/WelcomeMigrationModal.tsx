import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileUp,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  X,
  ClipboardPaste,
} from 'lucide-react';
import { DashboardData } from '../types';
import { apiFetch, fmtSar, fmtYer } from '../api';

export const WELCOME_DONE_KEY = 'mss_official_v2_welcome_done';

interface QuickRow {
  id: string;
  name: string;
  phone: string;
  openOrderTitle: string;
  openOrderTotalSar: string;
  paidAmount: string;
  paidCurrency: 'SAR' | 'YER';
}

interface Props {
  open: boolean;
  dashboard: DashboardData | null;
  onClose: () => void;
  onCompleted: () => void;
}

function makeEmptyRow(): QuickRow {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    phone: '',
    openOrderTitle: '',
    openOrderTotalSar: '',
    paidAmount: '',
    paidCurrency: 'YER',
  };
}

export default function WelcomeMigrationModal({ open, dashboard, onClose, onCompleted }: Props) {
  const [step, setStep] = useState<'choice' | 'restore'>('choice');
  const [restoreTab, setRestoreTab] = useState<'file' | 'quick'>('file');

  // File restore state
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [backupPayload, setBackupPayload] = useState<any>(null);
  const [backupPreview, setBackupPreview] = useState<any>(null);

  // Quick side-by-side entry + invoice paste parser
  const [rows, setRows] = useState<QuickRow[]>([makeEmptyRow(), makeEmptyRow()]);
  const [pasteInvoiceText, setPasteInvoiceText] = useState('');
  const [showPasteBox, setShowPasteBox] = useState(false);

  if (!open) return null;

  function markWelcomeDoneAndClose() {
    try {
      localStorage.setItem(WELCOME_DONE_KEY, '1');
    } catch {
      // ignore
    }
    onClose();
  }

  async function handlePickBackupFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const preview = await apiFetch('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: parsed, previewOnly: true }),
      });
      setBackupPayload(parsed);
      setBackupPreview(preview);
    } catch (err: any) {
      setError(err?.message || 'تعذر قراءة ملف النسخة الاحتياطية');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmFileRestore() {
    if (!backupPayload) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiFetch('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({
          backup: backupPayload,
          mode: 'merge',
          restoreSettings: true,
        }),
      });
      const st = res?.stats || {};
      setBackupPayload(null);
      setBackupPreview(null);
      setNotice(
        `تمت استعادة البيانات بنجاح ✓ (${st.customers || 0} زبونة/جهة، ${st.order_items || 0} طلب، ${st.payments || 0} دفعة، ${st.messages || 0} رسالة). قارني الإجماليات أدناه مع النسخة القديمة.`
      );
      onCompleted();
    } catch (err: any) {
      setError(err?.message || 'تعذر استعادة النسخة الاحتياطية');
    } finally {
      setBusy(false);
    }
  }

  function handleParsePastedInvoice() {
    const raw = pasteInvoiceText.trim();
    if (!raw) return;
    const nameMatch = raw.match(/(?:فاتورة[^—\-\n]*[—\-]\s*|الزبونة[:\s]+)([^\n(]+)/);
    const phoneMatch = raw.match(/\b((?:967|966|00967|05|77|73|71|78)\d{7,10})\b/);
    const totalSarMatch = raw.match(/الإجمالي[^\d]*([\d.,]+)\s*ر\.س/);
    const paidSarMatch = raw.match(/المدفوع[^\d]*([\d.,]+)\s*ر\.س/);
    const nextRow: QuickRow = {
      id: `${Date.now()}_parsed`,
      name: (nameMatch?.[1] || '').trim(),
      phone: (phoneMatch?.[1] || '').trim(),
      openOrderTitle: 'رصيد وطلبات مرحلة من النسخة القديمة',
      openOrderTotalSar: totalSarMatch ? totalSarMatch[1].replace(/,/g, '') : '',
      paidAmount: paidSarMatch ? paidSarMatch[1].replace(/,/g, '') : '',
      paidCurrency: 'SAR',
    };
    setRows((prev) => [nextRow, ...prev]);
    setPasteInvoiceText('');
    setShowPasteBox(false);
    setNotice('تم استخراج بيانات الفاتورة وإضافتها للجدول — راجعي الرقم واضغطي «حفظ الدفعة في المتجر»');
  }

  async function handleSaveQuickRows(e: React.FormEvent) {
    e.preventDefault();
    const validRows = rows.filter((r) => r.name.trim() && r.phone.trim());
    if (validRows.length === 0) {
      setError('أدخلي اسم ورقم واتساب زبونة واحدة على الأقل للحفظ');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    let savedCustomers = 0;
    let savedOrders = 0;
    let savedPayments = 0;

    try {
      for (const r of validRows) {
        let custId: number | null = null;
        try {
          const created = await apiFetch('/api/customers', {
            method: 'POST',
            body: JSON.stringify({
              name: r.name.trim(),
              phone: r.phone.trim(),
              notes: 'منتقلة من النسخة السابقة',
            }),
          });
          custId = created.id;
          savedCustomers++;
        } catch (err: any) {
          if (err?.statusCode === 409 && err?.payload?.existingCustomer?.id) {
            custId = err.payload.existingCustomer.id;
          } else {
            throw err;
          }
        }

        if (custId && Number(r.openOrderTotalSar) > 0) {
          const totalSar = Number(r.openOrderTotalSar);
          await apiFetch('/api/order-items', {
            method: 'POST',
            body: JSON.stringify({
              customer_id: custId,
              source_type: 'supplier',
              supplier_name: 'رصيد مرحّل',
              title: r.openOrderTitle.trim() || 'طلبات مفتوحة مرحلة من النسخة السابقة',
              quantity: 1,
              red_price_sar: totalSar,
              unit_sell_sar: totalSar,
              status: 'confirmed',
            }),
          });
          savedOrders++;
        }

        if (custId && Number(r.paidAmount) > 0) {
          await apiFetch(`/api/customers/${custId}/payments`, {
            method: 'POST',
            body: JSON.stringify({
              amount: Number(r.paidAmount),
              currency: r.paidCurrency,
              method: 'رصيد مرحّل',
              note: 'دفعة مرحلة من النسخة السابقة',
            }),
          });
          savedPayments++;
        }
      }

      setRows([makeEmptyRow()]);
      setNotice(
        `تم حفظ ${savedCustomers} زبونة، ${savedOrders} طلب مفتوح، و${savedPayments} دفعة مالية بنجاح ✓ راجعي شريط المطابقة أدناه.`
      );
      onCompleted();
    } catch (err: any) {
      setError(err?.message || 'حدث خطأ أثناء حفظ البيانات المرحلة');
    } finally {
      setBusy(false);
    }
  }

  const stats = dashboard?.stats;

  return (
    <div className="fixed inset-0 bg-slate-900/65 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-3xl max-w-3xl w-full shadow-2xl border border-slate-200 max-h-[92vh] overflow-y-auto p-5 sm:p-7 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-teal-700 to-rose-700 text-white flex items-center justify-center shadow-md shrink-0">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <div className="inline-flex items-center gap-1.5 bg-amber-100 text-amber-900 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full mb-1">
                الإصدار الرسمي الدائم 2.0.0
              </div>
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">أهلاً بكِ في النسخة الرسمية من «متجري الذكي»</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                تعمل هذه النسخة بجانب النسخة القديمة بأمان تام دون أن تمسحها حتى تنقلي بياناتك وتتحققي منها بنفسك.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={markWelcomeDoneAndClose}
            className="p-2 rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
            title="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Critical Warning against dual auto-reply */}
        <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
          <div className="text-xs text-amber-950 space-y-1 leading-relaxed">
            <div className="font-extrabold text-sm">تنبيه مهم قبل تشغيل الرد التلقائي:</div>
            <p>
              أوقفي <strong>«الرد التلقائي»</strong> في النسخة القديمة على هاتفك أولاً (اختاري «إيقاف البوت» أو «فصل مؤقت» هناك) قبل تفعيله هنا، حتى لا ترد النسختان على الزبونة نفسها مرتين.
            </p>
          </div>
        </div>

        {step === 'choice' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <button
              type="button"
              onClick={() => setStep('restore')}
              className="text-right p-5 rounded-2xl border-2 border-teal-600 bg-teal-50/50 hover:bg-teal-50 transition space-y-2 cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-teal-600 text-white flex items-center justify-center">
                <Upload className="w-5 h-5" />
              </div>
              <div className="font-extrabold text-base text-slate-900">استعادة بياناتي</div>
              <p className="text-xs text-slate-600 leading-relaxed">
                استوردي ملف النسخة الاحتياطية إن وجد، أو أدخلي الزبونات والأرصدة والطلبات المفتوحة بسرعة مع مطابقة المبالغ قبل حذف النسخة القديمة.
              </p>
            </button>

            <button
              type="button"
              onClick={markWelcomeDoneAndClose}
              className="text-right p-5 rounded-2xl border-2 border-slate-200 bg-white hover:border-rose-300 hover:bg-rose-50/30 transition space-y-2 cursor-pointer"
            >
              <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center">
                <Sparkles className="w-5 h-5" />
              </div>
              <div className="font-extrabold text-base text-slate-900">البدء من جديد</div>
              <p className="text-xs text-slate-600 leading-relaxed">
                ابدئي مباشرة بمتجر نظيف وجاهز للربط بواتساب. يمكنك العودة إلى شاشة نقل البيانات في أي وقت من صفحة الإعدادات.
              </p>
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Switch between JSON file import vs Rapid Side-by-Side Entry */}
            <div className="grid grid-cols-2 gap-1.5 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setRestoreTab('file');
                  setError('');
                }}
                className={`py-2.5 px-3 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  restoreTab === 'file' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                1. استيراد ملف نسخة احتياطية (.json)
              </button>
              <button
                type="button"
                onClick={() => {
                  setRestoreTab('quick');
                  setError('');
                }}
                className={`py-2.5 px-3 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  restoreTab === 'quick' ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600'
                }`}
              >
                2. إدخال سريع للزبونات والأرصدة المفتوحة
              </button>
            </div>

            {restoreTab === 'file' ? (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs text-slate-600 leading-relaxed">
                  إذا كان في نسختك السابقة زر <strong>«تصدير نسخة احتياطية (.json)»</strong> في الإعدادات، صدّري الملف منها ثم اختاريه هنا لنقل جميع الزبونات والمحادثات والصور والحسابات دفعة واحدة:
                </p>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handlePickBackupFile}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-2 bg-teal-600 hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
                >
                  <FileUp className="w-4 h-4" />
                  {busy ? 'جاري فحص الملف...' : 'اختيار ملف النسخة الاحتياطية (.json)'}
                </button>

                {backupPreview && (
                  <div className="p-4 rounded-xl bg-white border-2 border-teal-300 space-y-3 text-xs">
                    <div className="font-extrabold text-teal-900">ملخص فحص الملف قبل الاستعادة:</div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      <div className="p-2 rounded-lg bg-slate-50">الزبونات والجهات: <strong>{backupPreview.counts?.customers || 0}</strong></div>
                      <div className="p-2 rounded-lg bg-slate-50">الطلبات: <strong>{backupPreview.counts?.order_items || 0}</strong></div>
                      <div className="p-2 rounded-lg bg-slate-50">الدفعات المالية: <strong>{backupPreview.counts?.payments || 0}</strong></div>
                      <div className="p-2 rounded-lg bg-slate-50">الرسائل: <strong>{backupPreview.counts?.messages || 0}</strong></div>
                      <div className="p-2 rounded-lg bg-slate-50">الكتالوج: <strong>{backupPreview.counts?.catalog_items || 0}</strong></div>
                      <div className="p-2 rounded-lg bg-slate-50">الصور والوسائط: <strong>{backupPreview.counts?.mediaFiles || 0}</strong></div>
                    </div>
                    {backupPreview.totals && (
                      <div className="p-2.5 rounded-lg bg-teal-50 text-teal-950 font-bold">
                        إجمالي المبيعات بالملف: {fmtSar(backupPreview.totals.totalSellSar)} ({fmtYer(backupPreview.totals.totalSellYer)}) •
                        المدفوع: {fmtSar(backupPreview.totals.totalPaidSar)} •
                        المتبقي: {fmtSar(backupPreview.totals.totalRemainingSar)} ({fmtYer(backupPreview.totals.totalRemainingYer)})
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleConfirmFileRestore}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      تأكيد استعادة البيانات الآن (مع حفظ نسخة أمان تلقائية)
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={handleSaveQuickRows} className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-600">
                    إذا لم يتوفر زر التصدير في نسختك القديمة، افتحي النسخة القديمة بجانب هذه النسخة وسجّلي الزبونات وأرصدتهن المفتوحة هنا في ثوانٍ:
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowPasteBox(!showPasteBox)}
                    className="inline-flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 px-3 py-1.5 rounded-xl text-[11px] font-bold cursor-pointer"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5 text-rose-600" />
                    لصق نص فاتورة من واتساب
                  </button>
                </div>

                {showPasteBox && (
                  <div className="p-3 rounded-xl bg-white border border-rose-200 space-y-2">
                    <textarea
                      rows={3}
                      placeholder="الصقي نص فاتورة أرسلتِها سابقاً للزبونة في واتساب لاستخراج الاسم والمبالغ تلقائياً..."
                      value={pasteInvoiceText}
                      onChange={(e) => setPasteInvoiceText(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 p-2 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleParsePastedInvoice}
                      className="bg-rose-600 text-white px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
                    >
                      تحليل الفاتورة وإضافتها للجدول
                    </button>
                  </div>
                )}

                <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                  {rows.map((row, idx) => (
                    <div key={row.id} className="p-3 rounded-xl bg-white border border-slate-200 space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
                        <span>زبونة #{idx + 1}</span>
                        {rows.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setRows((prev) => prev.filter((x) => x.id !== row.id))}
                            className="text-red-500 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          placeholder="اسم الزبونة"
                          value={row.name}
                          onChange={(e) =>
                            setRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, name: e.target.value } : x)))
                          }
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          dir="ltr"
                          placeholder="رقم الواتساب (96777...)"
                          value={row.phone}
                          onChange={(e) =>
                            setRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, phone: e.target.value } : x)))
                          }
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono text-left"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <input
                          placeholder="وصف الطلبات المفتوحة (اختياري)"
                          value={row.openOrderTitle}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x) => (x.id === row.id ? { ...x, openOrderTitle: e.target.value } : x))
                            )
                          }
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="number"
                          step="0.01"
                          placeholder="إجمالي الطلبات (ر.س)"
                          value={row.openOrderTotalSar}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x) => (x.id === row.id ? { ...x, openOrderTotalSar: e.target.value } : x))
                            )
                          }
                          className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                        />
                        <div className="flex gap-1">
                          <input
                            type="number"
                            step="0.01"
                            placeholder="المدفوع / العربون"
                            value={row.paidAmount}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) => (x.id === row.id ? { ...x, paidAmount: e.target.value } : x))
                              )
                            }
                            className="flex-1 min-w-0 rounded-lg border border-slate-200 px-2 py-1.5 text-xs"
                          />
                          <select
                            value={row.paidCurrency}
                            onChange={(e) =>
                              setRows((prev) =>
                                prev.map((x) =>
                                  x.id === row.id ? { ...x, paidCurrency: e.target.value as 'SAR' | 'YER' } : x
                                )
                              )
                            }
                            className="rounded-lg border border-slate-200 px-1.5 py-1.5 text-[11px] font-bold bg-slate-50"
                          >
                            <option value="YER">ر.ي</option>
                            <option value="SAR">ر.س</option>
                          </select>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setRows((prev) => [...prev, makeEmptyRow()])}
                    className="inline-flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    إضافة سطر زبونة آخر
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-5 py-2 rounded-xl text-xs font-extrabold cursor-pointer disabled:opacity-50"
                  >
                    <UserPlus className="w-4 h-4" />
                    {busy ? 'جاري الحفظ...' : 'حفظ الدفعة في المتجر'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-bold">
            {error}
          </div>
        )}
        {notice && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {/* S2-6: Live Totals Reconciliation Bar before uninstalling old app */}
        <div className="p-4 rounded-2xl bg-slate-900 text-white space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-amber-300">
              شريط مطابقة الأعداد والمبالغ المحفوظة الآن في النسخة الرسمية 2.0:
            </span>
            <span className="text-[11px] text-slate-300">
              لا تحذفي النسخة القديمة قبل التأكد من تطابق هذه الأرقام معها
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-white/10">
              <div className="text-slate-300 text-[11px]">عدد الزبونات</div>
              <div className="font-extrabold text-base">{stats?.customersCount ?? 0}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-white/10">
              <div className="text-slate-300 text-[11px]">القطع المؤكدة</div>
              <div className="font-extrabold text-base">{stats?.totalPieces ?? 0}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-white/10">
              <div className="text-slate-300 text-[11px]">إجمالي المبيعات</div>
              <div className="font-extrabold text-sm">{fmtSar(stats?.totalRevenueSar)}</div>
              <div className="text-[11px] text-amber-300">{fmtYer(stats?.totalRevenueYer)}</div>
            </div>
            <div className="p-2.5 rounded-xl bg-white/10">
              <div className="text-slate-300 text-[11px]">إجمالي المتبقي للتحصيل</div>
              <div className="font-extrabold text-sm text-rose-300">{fmtSar(stats?.totalRemainingSar)}</div>
              <div className="text-[11px] text-rose-200">{fmtYer(stats?.totalRemainingYer)}</div>
            </div>
          </div>
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={markWelcomeDoneAndClose}
              className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-extrabold text-xs px-5 py-2 rounded-xl cursor-pointer"
            >
              تم — الدخول إلى متجري الذكي
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
