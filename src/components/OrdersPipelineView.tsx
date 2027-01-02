import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  KanbanSquare,
  ArrowLeft,
  History,
  ShoppingBag,
  Search,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { AuditLogEntry, OrderItem } from '../types';
import { apiFetch, fmtSar, fmtYer, STATUS_META } from '../api';
import { invalidateStoreQueries } from '../queryClient';
import { formatLocalDateTimeDisplay } from '../utils/dateTime';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

interface Props {
  onGlobalRefresh: () => void;
}

const STAGES: Array<{ id: OrderItem['status']; label: string; color: string; next?: OrderItem['status']; nextLabel?: string }> = [
  { id: 'quoted', label: 'تسعير', color: 'border-slate-300 bg-slate-50', next: 'confirmed', nextLabel: 'تأكيد للسلة' },
  { id: 'confirmed', label: 'مؤكد', color: 'border-sky-300 bg-sky-50/70', next: 'ordered', nextLabel: 'تم الطلب' },
  { id: 'ordered', label: 'تم الطلب', color: 'border-indigo-300 bg-indigo-50/70', next: 'shipping', nextLabel: 'في الشحن' },
  { id: 'shipping', label: 'في الشحن', color: 'border-amber-300 bg-amber-50/70', next: 'arrived', nextLabel: 'وصلت الشحنة' },
  { id: 'arrived', label: 'وصل', color: 'border-rose-300 bg-rose-50/70', next: 'sorted', nextLabel: 'تم الفرز' },
  { id: 'sorted', label: 'تم الفرز', color: 'border-emerald-300 bg-emerald-50/70', next: 'delivered', nextLabel: 'تم التسليم' },
  { id: 'delivered', label: 'تم التسليم', color: 'border-teal-300 bg-teal-50/70' },
];

export default function OrdersPipelineView({ onGlobalRefresh }: Props) {
  const { notify } = useToast();
  const [activeStage, setActiveStage] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [expandedAuditItemId, setExpandedAuditItemId] = useState<number | null>(null);

  const itemsQuery = useQuery({
    queryKey: ['order-items'],
    queryFn: () => apiFetch<OrderItem[]>('/api/order-items'),
    refetchInterval: 10000,
  });

  const auditQuery = useQuery({
    queryKey: ['audit-logs', 'order_item', expandedAuditItemId],
    queryFn: () =>
      apiFetch<AuditLogEntry[]>(
        expandedAuditItemId
          ? `/api/audit-logs?entity_type=order_item&entity_id=${expandedAuditItemId}&limit=30`
          : '/api/audit-logs?entity_type=order_item&limit=30'
      ),
    enabled: expandedAuditItemId !== null,
  });

  const items = itemsQuery.data || [];

  const stageCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const st of STAGES) counts[st.id] = 0;
    for (const it of items) {
      if (it.status === 'cancelled') continue;
      counts.all++;
      if (counts[it.status] !== undefined) counts[it.status]++;
    }
    return counts;
  }, [items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (it.status === 'cancelled') return false;
      if (activeStage !== 'all' && it.status !== activeStage) return false;
      if (q) {
        return (
          (it.title || '').toLowerCase().includes(q) ||
          (it.customer_name || '').toLowerCase().includes(q) ||
          (it.sku || '').toLowerCase().includes(q) ||
          String(it.bag_number || '').includes(q)
        );
      }
      return true;
    });
  }, [items, activeStage, search]);

  async function moveStage(it: OrderItem, nextStatus: OrderItem['status']) {
    if (busyId === it.id) return;
    setBusyId(it.id);
    try {
      await apiFetch(`/api/order-items/${it.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      notify('success', `تم نقل «${it.title}» إلى مرحلة «${STATUS_META[nextStatus]?.label || nextStatus}» ✓`);
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تحديث مرحلة الطلب');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <KanbanSquare className="w-5 h-5 text-rose-600" />
            لوحة مراحل الطلبات
          </h1>
          <p className="text-xs text-slate-500">
            متابعة كل قطعة خطوة بخطوة: تسعير ← مؤكد ← تم الطلب ← في الشحن ← وصل ← تم الفرز ← تم التسليم، مع سجل تغييرات زمني
          </p>
        </div>
        <PageRefreshBar
          updatedAt={itemsQuery.dataUpdatedAt}
          isFetching={itemsQuery.isFetching}
          onRefresh={() => itemsQuery.refetch()}
        />
      </div>

      {/* Stage Filter Chips */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveStage('all')}
          className={`px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition ${
            activeStage === 'all'
              ? 'bg-slate-900 text-white'
              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
          }`}
        >
          الكل ({stageCounts.all})
        </button>
        {STAGES.map((st) => (
          <button
            key={st.id}
            type="button"
            onClick={() => setActiveStage(st.id)}
            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold cursor-pointer transition border ${
              activeStage === st.id
                ? 'bg-rose-600 text-white border-rose-600'
                : `${st.color} text-slate-800 hover:opacity-90`
            }`}
          >
            {st.label} ({stageCounts[st.id] || 0})
          </button>
        ))}

        <div className="relative mr-auto min-w-[200px] flex-1 sm:flex-none">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="بحث بالزبونة أو المنتج أو الكود..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full rounded-xl border border-slate-200 bg-white pr-8 pl-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
          />
        </div>
      </div>

      {/* Pipeline Cards */}
      {filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-dashed border-slate-200 p-12 text-center">
          <ShoppingBag className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <p className="text-sm font-bold text-slate-600">لا توجد طلبات في هذه المرحلة حالياً</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {filtered.map((it) => {
            const stageMeta = STAGES.find((s) => s.id === it.status);
            const isAuditOpen = expandedAuditItemId === it.id;
            return (
              <div
                key={it.id}
                className={`bg-white rounded-2xl border-2 p-4 shadow-2xs flex flex-col justify-between gap-3 ${
                  stageMeta?.color || 'border-slate-200'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-14 h-14 rounded-xl bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center">
                    {it.image_url ? (
                      <img src={it.image_url} alt={it.title} className="w-full h-full object-cover" />
                    ) : (
                      <ShoppingBag className="w-5 h-5 text-slate-300" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-extrabold">
                        كيس #{it.bag_number || '—'}
                      </span>
                      <span className="text-xs font-extrabold text-slate-900 truncate">{it.customer_name}</span>
                    </div>
                    <div className="font-bold text-sm text-slate-800 truncate mt-1">{it.title}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap gap-2">
                      {it.size && <span>مقاس {it.size}</span>}
                      {it.color && <span>لون {it.color}</span>}
                      <span>×{it.quantity}</span>
                      {it.sku && <span className="font-mono">{it.sku}</span>}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-200/70">
                  <div>
                    <div className="font-extrabold text-slate-900">{fmtSar(it.total_sell_sar)}</div>
                    <div className="text-rose-600 font-bold text-[11px]">{fmtYer(it.total_sell_yer)}</div>
                  </div>
                  <span className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold ${STATUS_META[it.status]?.color || 'bg-slate-100'}`}>
                    {STATUS_META[it.status]?.label || it.status}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {stageMeta?.next && (
                    <button
                      type="button"
                      disabled={busyId === it.id}
                      onClick={() => moveStage(it, stageMeta.next!)}
                      className="flex-1 inline-flex items-center justify-center gap-1 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      <span>{stageMeta.nextLabel}</span>
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <select
                    disabled={busyId === it.id}
                    value={it.status}
                    onChange={(e) => moveStage(it, e.target.value as OrderItem['status'])}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 cursor-pointer"
                  >
                    {STAGES.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setExpandedAuditItemId(isAuditOpen ? null : it.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-[11px] font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                    title="سجل التغييرات"
                  >
                    <History className="w-3.5 h-3.5" />
                    {isAuditOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </button>
                </div>

                {isAuditOpen && (
                  <div className="p-2.5 rounded-xl bg-white border border-slate-200 text-[11px] space-y-1.5">
                    <div className="font-extrabold text-slate-700 flex items-center gap-1">
                      <History className="w-3.5 h-3.5 text-rose-600" />
                      سجل تغييرات القطعة
                    </div>
                    {auditQuery.isLoading ? (
                      <div className="text-slate-400">جاري التحميل...</div>
                    ) : !auditQuery.data || auditQuery.data.length === 0 ? (
                      <div className="text-slate-400">لا توجد تغييرات مسجلة بعد.</div>
                    ) : (
                      auditQuery.data.map((log) => (
                        <div key={log.id} className="flex items-center justify-between gap-2 border-t border-slate-100 pt-1">
                          <span className="text-slate-700 font-semibold">
                            {log.from_value ? `${STATUS_META[log.from_value]?.label || log.from_value} ← ` : ''}
                            {STATUS_META[log.to_value]?.label || log.to_value || log.action}
                          </span>
                          <span className="text-slate-400 shrink-0">{formatLocalDateTimeDisplay(log.created_at)}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
