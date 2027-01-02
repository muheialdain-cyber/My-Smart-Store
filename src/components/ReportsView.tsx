import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  Download,
  TrendingUp,
  Users,
  Layers,
  Calendar,
  Truck,
  History,
} from 'lucide-react';
import { AuditLogEntry, FinancialReportsData } from '../types';
import { apiFetch, fmtSar, fmtYer, BATCH_STATUS_META, STATUS_META } from '../api';
import { shareOrDownloadFile } from '../storage/phoneSqlite';
import { formatLocalDateTimeDisplay } from '../utils/dateTime';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

export default function ReportsView() {
  const { notify } = useToast();
  const [subTab, setSubTab] = useState<'customers' | 'batches' | 'monthly' | 'audit'>('customers');
  const [exporting, setExporting] = useState(false);

  const reportsQuery = useQuery({
    queryKey: ['reports'],
    queryFn: () => apiFetch<FinancialReportsData>('/api/reports'),
    refetchInterval: 15000,
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs', 'all'],
    queryFn: () => apiFetch<AuditLogEntry[]>('/api/audit-logs?limit=100'),
    enabled: subTab === 'audit',
  });

  const report = reportsQuery.data;

  async function exportReportCsv() {
    if (!report || exporting) return;
    setExporting(true);
    try {
      let header: string[] = [];
      let rows: Array<Array<string | number>> = [];
      let fileTag = 'report';

      if (subTab === 'customers') {
        fileTag = 'customer-balances';
        header = ['رقم الكيس', 'الزبونة', 'الجوال', 'القطع', 'الإجمالي (ر.س)', 'المدفوع (ر.س)', 'المتبقي (ر.س)', 'المتبقي (ر.ي)'];
        rows = report.customerBalances.map((c) => [
          `#${c.bag_number || ''}`,
          c.name,
          c.phone || '',
          c.pieces,
          c.total_sar,
          c.paid_sar,
          c.remaining_sar,
          c.remaining_yer,
        ]);
      } else if (subTab === 'batches') {
        fileTag = 'batch-profits';
        header = ['الدفعة', 'الحالة', 'القطع', 'المبيعات (ر.س)', 'التكلفة (ر.س)', 'الشحن المحصل (ر.س)', 'الكوبون (ر.س)', 'شحن إضافي (ر.س)', 'صافي الربح (ر.س)', 'صافي الربح (ر.ي)'];
        rows = report.batchProfits.map((b) => [
          b.name,
          BATCH_STATUS_META[b.status]?.label || b.status,
          b.pieces,
          b.total_sell_sar,
          b.total_cost_sar,
          b.shipping_collected_sar,
          b.coupon_discount_sar,
          b.extra_shipping_sar,
          b.net_profit_sar,
          b.net_profit_yer,
        ]);
      } else {
        fileTag = 'monthly-profits';
        header = ['الشهر', 'القطع', 'المبيعات (ر.س)', 'التكلفة (ر.س)', 'الشحن المحصل (ر.س)', 'صافي الربح (ر.س)', 'صافي الربح (ر.ي)'];
        rows = report.monthlyProfits.map((m) => [
          m.month,
          m.pieces,
          m.revenue_sar,
          m.cost_sar,
          m.shipping_collected_sar,
          m.net_profit_sar,
          m.net_profit_yer,
        ]);
      }

      const csv =
        '\uFEFF' +
        [header, ...rows]
          .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))
          .join('\n');

      await shareOrDownloadFile({
        fileName: `my-smart-store-${fileTag}-${new Date().toISOString().slice(0, 10)}.csv`,
        content: csv,
        mimeType: 'text/csv;charset=utf-8;',
        title: 'تقرير مالي - متجري الذكي',
      });
      notify('success', 'تم تجهيز ملف التقرير المالي (CSV) ✓');
    } catch (err: any) {
      if (err?.name !== 'AbortError') notify('error', err?.message || 'تعذر تصدير التقرير');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-rose-600" />
            التقارير المالية والأرباح وسجل التغييرات
          </h1>
          <p className="text-xs text-slate-500">
            حسابات موحّدة: المتبقي على كل زبونة، صافي الربح حسب الدفعة وحسب الشهر، مع فصل الشحن المحصّل بوضوح
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PageRefreshBar
            updatedAt={reportsQuery.dataUpdatedAt}
            isFetching={reportsQuery.isFetching}
            onRefresh={() => {
              reportsQuery.refetch();
              if (subTab === 'audit') auditQuery.refetch();
            }}
          />
          {report && subTab !== 'audit' && (
            <button
              type="button"
              disabled={exporting}
              onClick={exportReportCsv}
              className="flex items-center gap-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Download className="w-4 h-4 text-rose-600" />
              تصدير التقرير (CSV)
            </button>
          )}
        </div>
      </div>

      {/* Top Financial Summary Strip */}
      {report && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <div className="text-xs font-bold text-slate-500">إجمالي المبيعات المؤكدة</div>
            <div className="text-lg font-extrabold text-slate-900 mt-1">{fmtSar(report.summary.totalRevenueSar)}</div>
            <div className="text-xs font-bold text-rose-600">{fmtYer(report.summary.totalRevenueYer)}</div>
          </div>

          <div className="bg-emerald-50 rounded-2xl border border-emerald-200 p-4">
            <div className="text-xs font-bold text-emerald-800 flex items-center gap-1">
              <TrendingUp className="w-3.5 h-3.5" />
              صافي الربح الموحّد
            </div>
            <div className="text-lg font-extrabold text-emerald-900 mt-1">{fmtSar(report.summary.totalProfitSar)}</div>
            <div className="text-xs font-bold text-emerald-700">{fmtYer(report.summary.totalProfitYer)}</div>
          </div>

          <div className="bg-sky-50 rounded-2xl border border-sky-200 p-4">
            <div className="text-xs font-bold text-sky-800 flex items-center gap-1">
              <Truck className="w-3.5 h-3.5" />
              الشحن المحصّل من الزبونات
            </div>
            <div className="text-lg font-extrabold text-sky-900 mt-1">
              {fmtSar(report.summary.totalShippingCollectedSar)}
            </div>
            <div className="text-[11px] font-bold text-sky-700">
              {report.includeShippingInProfit ? 'مُدرج ضمن الربح (حسب الإعدادات)' : 'معروض منفصلاً وليس ضمن الربح'}
            </div>
          </div>

          <div className="bg-rose-50 rounded-2xl border border-rose-200 p-4">
            <div className="text-xs font-bold text-rose-800">إجمالي المتبقي عند الزبونات</div>
            <div className="text-lg font-extrabold text-rose-900 mt-1">{fmtSar(report.summary.totalRemainingSar)}</div>
            <div className="text-xs font-bold text-rose-700">{fmtYer(report.summary.totalRemainingYer)}</div>
          </div>
        </div>
      )}

      {/* Report Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'customers', label: 'المتبقي على كل زبونة', icon: Users },
          { id: 'batches', label: 'الربح حسب الدفعة', icon: Layers },
          { id: 'monthly', label: 'الربح حسب الشهر', icon: Calendar },
          { id: 'audit', label: 'سجل التغييرات الزمني', icon: History },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as any)}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold cursor-pointer transition ${
                subTab === t.id
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tables */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        {!report ? (
          <div className="p-10 text-center text-xs text-slate-400">جاري تجهيز التقارير...</div>
        ) : subTab === 'customers' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="p-3">الكيس</th>
                  <th className="p-3">الزبونة</th>
                  <th className="p-3">القطع</th>
                  <th className="p-3">الإجمالي</th>
                  <th className="p-3">المدفوع</th>
                  <th className="p-3">المتبقي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.customerBalances.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-400">لا توجد أرصدة مسجلة بعد.</td>
                  </tr>
                ) : (
                  report.customerBalances.map((c) => (
                    <tr key={c.customer_id} className="hover:bg-slate-50">
                      <td className="p-3 font-extrabold text-rose-600">#{c.bag_number || '—'}</td>
                      <td className="p-3 font-bold text-slate-900">
                        {c.name}
                        <div className="text-[10px] text-slate-400 font-normal">{c.phone}</div>
                      </td>
                      <td className="p-3 font-bold">{c.pieces}</td>
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{fmtSar(c.total_sar)}</div>
                        <div className="text-[11px] text-slate-500">{fmtYer(c.total_yer)}</div>
                      </td>
                      <td className="p-3 text-emerald-700 font-bold">
                        {fmtSar(c.paid_sar)}
                        <div className="text-[11px]">{fmtYer(c.paid_yer)}</div>
                      </td>
                      <td className="p-3">
                        {c.remaining_sar > 0 || c.remaining_yer > 0 ? (
                          <div className="font-extrabold text-rose-700">
                            {fmtSar(c.remaining_sar)}
                            <div className="text-[11px]">{fmtYer(c.remaining_yer)}</div>
                          </div>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">مسدّد ✓</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : subTab === 'batches' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="p-3">الدفعة</th>
                  <th className="p-3">القطع</th>
                  <th className="p-3">المبيعات</th>
                  <th className="p-3">التكلفة</th>
                  <th className="p-3">الشحن المحصّل</th>
                  <th className="p-3">الكوبون / إضافي</th>
                  <th className="p-3">صافي الربح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.batchProfits.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400">لا توجد دفعات شراء مسجلة بعد.</td>
                  </tr>
                ) : (
                  report.batchProfits.map((b) => (
                    <tr key={b.batch_id} className="hover:bg-slate-50">
                      <td className="p-3">
                        <div className="font-bold text-slate-900">{b.name}</div>
                        <span className="text-[10px] text-slate-500">
                          {BATCH_STATUS_META[b.status]?.label || b.status}
                        </span>
                      </td>
                      <td className="p-3 font-bold">{b.pieces}</td>
                      <td className="p-3 font-bold">{fmtSar(b.total_sell_sar)}</td>
                      <td className="p-3 text-slate-600">{fmtSar(b.total_cost_sar)}</td>
                      <td className="p-3 text-sky-700 font-bold">{fmtSar(b.shipping_collected_sar)}</td>
                      <td className="p-3 text-[11px]">
                        <span className="text-emerald-700">+{fmtSar(b.coupon_discount_sar)}</span> /{' '}
                        <span className="text-amber-700">-{fmtSar(b.extra_shipping_sar)}</span>
                      </td>
                      <td className="p-3">
                        <div className="font-extrabold text-emerald-700">{fmtSar(b.net_profit_sar)}</div>
                        <div className="text-[11px] text-emerald-600">{fmtYer(b.net_profit_yer)}</div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : subTab === 'monthly' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="p-3">الشهر</th>
                  <th className="p-3">القطع</th>
                  <th className="p-3">المبيعات</th>
                  <th className="p-3">التكلفة</th>
                  <th className="p-3">الشحن المحصّل</th>
                  <th className="p-3">صافي الربح</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.monthlyProfits.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-400">لا توجد مبيعات شهرية مسجلة بعد.</td>
                  </tr>
                ) : (
                  report.monthlyProfits.map((m) => (
                    <tr key={m.month} className="hover:bg-slate-50">
                      <td className="p-3 font-extrabold text-slate-900">{m.month}</td>
                      <td className="p-3 font-bold">{m.pieces}</td>
                      <td className="p-3 font-bold">{fmtSar(m.revenue_sar)}</td>
                      <td className="p-3 text-slate-600">{fmtSar(m.cost_sar)}</td>
                      <td className="p-3 text-sky-700 font-bold">{fmtSar(m.shipping_collected_sar)}</td>
                      <td className="p-3">
                        <div className="font-extrabold text-emerald-700">{fmtSar(m.net_profit_sar)}</div>
                        <div className="text-[11px] text-emerald-600">{fmtYer(m.net_profit_yer)}</div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {auditQuery.isLoading ? (
              <div className="p-8 text-center text-xs text-slate-400">جاري تحميل سجل التغييرات...</div>
            ) : !auditQuery.data || auditQuery.data.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">لا توجد تغييرات مسجلة في السجل بعد.</div>
            ) : (
              auditQuery.data.map((log) => (
                <div key={log.id} className="p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[10px] ml-1.5">
                        {log.entity_type === 'order_item'
                          ? 'طلب'
                          : log.entity_type === 'batch'
                          ? 'دفعة شراء'
                          : log.entity_type === 'payment'
                          ? 'دفعة مالية'
                          : 'زبونة'}
                      </span>
                      {log.note || `#${log.entity_id}`}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {log.from_value ? `${STATUS_META[log.from_value]?.label || log.from_value} ← ` : ''}
                      <strong className="text-slate-800">{STATUS_META[log.to_value]?.label || log.to_value || log.action}</strong>
                    </div>
                  </div>
                  <span className="text-[11px] text-slate-400">{formatLocalDateTimeDisplay(log.created_at)}</span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
