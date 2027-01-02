import React, { useEffect, useState, useRef, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Send,
  Bot,
  User,
  Check,
  X,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  ShoppingBag,
  PauseCircle,
  PlayCircle,
  DollarSign,
  MessageCircle,
  Search,
  Archive,
  FileText,
  Download,
  Upload,
  AlertTriangle,
  History,
  Maximize2,
  Store,
  Sparkles,
  ExternalLink,
  Loader2,
  ShoppingCart,
  ArrowRight,
  UserCheck,
} from 'lucide-react';
import { Customer, ChatMessage, ArchiveStats, CatalogItem } from '../types';
import { apiFetch, fmtSar, fmtYer, openWhatsAppDirect } from '../api';
import { buildSheinSearchUrl } from '../utils/geminiClient';
import { invalidateStoreQueries } from '../queryClient';
import { formatLocalDateTimeDisplay, parseStoreDate } from '../utils/dateTime';
import PageRefreshBar from './PageRefreshBar';
import { useToast } from './ToastProvider';

interface Props {
  onGlobalRefresh: () => void;
}

const CONTACT_TYPE_META: Record<
  'customer' | 'supplier' | 'other',
  { label: string; shortLabel: string; badgeClass: string; avatarClass: string }
> = {
  customer: {
    label: 'زبونة',
    shortLabel: '🛍️ زبونة',
    badgeClass: 'bg-rose-100 text-rose-700 border-rose-200',
    avatarClass: 'from-rose-500 to-pink-600',
  },
  supplier: {
    label: 'تاجر / مورد',
    shortLabel: '🏪 تاجر',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
    avatarClass: 'from-purple-600 to-indigo-600',
  },
  other: {
    label: 'محادثة أخرى',
    shortLabel: '💬 أخرى',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    avatarClass: 'from-slate-500 to-slate-700',
  },
};

export default function ChatsView({ onGlobalRefresh }: Props) {
  const { notify } = useToast();

  const [searchQuery, setSearchQuery] = useState('');
  const [contactTypeTab, setContactTypeTab] = useState<'all' | 'customer' | 'supplier' | 'other'>('all');
  const [chatFilter, setChatFilter] = useState<'all' | 'drafts' | 'deleted' | 'media'>('all');
  const [threadSearch, setThreadSearch] = useState('');

  const [selectedId, setSelectedId] = useState<number | null>(null);
  // P2-7: On mobile (< lg), start with chat list visible; tapping a chat opens full-screen conversation with Back button
  const [mobileShowThread, setMobileShowThread] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [draftEdits, setDraftEdits] = useState<Record<number, string>>({});
  const [sending, setSending] = useState(false);
  const [busyMsgId, setBusyMsgId] = useState<number | null>(null);
  const [busyHeader, setBusyHeader] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  const [expandedEdits, setExpandedEdits] = useState<Record<number, boolean>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Manual incoming message entry state
  const [showSim, setShowSim] = useState(false);
  const [simName, setSimName] = useState('');
  const [simPhone, setSimPhone] = useState('');
  const [simBody, setSimBody] = useState('');
  const [simFile, setSimFile] = useState<File | null>(null);
  const [simLoading, setSimLoading] = useState(false);

  // WhatsApp Export Chat (.txt) import modal
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importName, setImportName] = useState('');
  const [importPhone, setImportPhone] = useState('');
  const [importOwnerName, setImportOwnerName] = useState('');
  const [importContactType, setImportContactType] = useState<'auto' | 'customer' | 'supplier' | 'other'>('auto');
  const [importSenders, setImportSenders] = useState<Array<{ name: string; count: number }>>([]);
  const [importPreviewCount, setImportPreviewCount] = useState<number | null>(null);
  const [importLoading, setImportLoading] = useState(false);

  // Inline quick Red Price modal for quoted items
  const [quickRedVal, setQuickRedVal] = useState('');
  const [pricingItemId, setPricingItemId] = useState<number | null>(null);
  const [selectedCatalogByItem, setSelectedCatalogByItem] = useState<Record<number, string>>({});
  const [imageInsights, setImageInsights] = useState<Record<number, any>>({});
  const [analyzingMsgId, setAnalyzingMsgId] = useState<number | null>(null);

  // P2-2: Track scroll position so polling NEVER yanks the user down while reading older messages
  const feedRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef<boolean>(true);
  const prevThreadIdRef = useRef<number | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  const chatsQuery = useQuery({
    queryKey: ['chats', searchQuery.trim(), chatFilter, contactTypeTab],
    queryFn: async () => {
      const qs = new URLSearchParams();
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      if (chatFilter !== 'all') qs.set('filter', chatFilter);
      if (contactTypeTab !== 'all') qs.set('type', contactTypeTab);
      const queryStr = qs.toString() ? `?${qs.toString()}` : '';
      return apiFetch<Customer[]>(`/api/chats${queryStr}`);
    },
    refetchInterval: 5000,
  });

  const archiveStatsQuery = useQuery({
    queryKey: ['archive-stats'],
    queryFn: () => apiFetch<ArchiveStats>('/api/archive/stats'),
    refetchInterval: 10000,
  });

  const catalogQuery = useQuery({
    queryKey: ['catalog'],
    queryFn: () => apiFetch<CatalogItem[]>('/api/catalog'),
    staleTime: 15000,
  });

  const threadQuery = useQuery({
    queryKey: ['chat-thread', selectedId, threadSearch.trim()],
    queryFn: async () => {
      const qs = threadSearch.trim() ? `?q=${encodeURIComponent(threadSearch.trim())}` : '';
      return apiFetch<{ customer: Customer; messages: ChatMessage[] }>(`/api/chats/${selectedId}/messages${qs}`);
    },
    enabled: Boolean(selectedId),
    refetchInterval: 4500,
  });

  // P2-6: Guarantee newest-first ordering across both server & phone
  const chats = useMemo(() => {
    const list = [...(chatsQuery.data || [])];
    list.sort((a, b) => {
      const ta = parseStoreDate(a.last_message_at || a.updated_at || a.created_at)?.getTime() || 0;
      const tb = parseStoreDate(b.last_message_at || b.updated_at || b.created_at)?.getTime() || 0;
      return tb - ta || b.id - a.id;
    });
    return list;
  }, [chatsQuery.data]);

  const archiveStats = archiveStatsQuery.data || null;
  const catalogItems = catalogQuery.data || [];
  const activeCustomer = threadQuery.data?.customer || null;
  const messages = threadQuery.data?.messages || [];

  // Auto-select first chat on wide desktop screens only (on mobile < 1024px show list first per P2-7)
  useEffect(() => {
    if (!selectedId && chats.length > 0 && typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setSelectedId(chats[0].id);
    }
  }, [chats, selectedId]);

  // P2-2: Populate draft text ONLY for newly arrived draft IDs — NEVER clobber a draft the user is actively editing!
  useEffect(() => {
    if (!messages.length) return;
    setDraftEdits((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const m of messages) {
        if (m.status === 'draft' && next[m.id] === undefined) {
          next[m.id] = m.body;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [messages]);

  // Clear unread badge on the sidebar immediately after opening a thread
  useEffect(() => {
    if (selectedId && threadQuery.isSuccess) {
      chatsQuery.refetch().catch(() => {});
    }
  }, [selectedId, threadQuery.isSuccess]);

  // P2-2: Smart auto-scroll — scroll on thread switch or when new messages arrive AND user is already near bottom
  useEffect(() => {
    const switchedThread = prevThreadIdRef.current !== selectedId;
    const grew = messages.length > prevMsgCountRef.current;
    prevThreadIdRef.current = selectedId;
    prevMsgCountRef.current = messages.length;

    if (!threadSearch.trim() && (switchedThread || (grew && isNearBottomRef.current))) {
      if (switchedThread) isNearBottomRef.current = true;
      endRef.current?.scrollIntoView({ behavior: switchedThread ? 'auto' : 'smooth' });
    }
  }, [messages.length, selectedId, threadSearch]);

  function handleFeedScroll() {
    const el = feedRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 120;
  }

  function handleRefreshAll() {
    chatsQuery.refetch();
    archiveStatsQuery.refetch();
    if (selectedId) threadQuery.refetch();
  }

  async function handleSendManual(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId || !replyText.trim() || sending) return;
    const text = replyText.trim();
    setSending(true);
    try {
      const res = await apiFetch(`/api/chats/${selectedId}/send`, {
        method: 'POST',
        body: JSON.stringify({ body: text }),
      });
      setReplyText('');
      isNearBottomRef.current = true;
      if (!res?.delivery?.delivered) {
        notify(
          'warn',
          'تعذر الإرسال المباشر لأن واتساب غير متصل حالياً — بقيت الرسالة ظاهرة مع زر «إعادة الإرسال».'
        );
      } else {
        notify('success', 'تم إرسال الرسالة للزبونة ✓');
      }
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'فشل إرسال الرسالة');
    } finally {
      setSending(false);
    }
  }

  async function handleSendViaWhatsAppApp() {
    if (!selectedId || !replyText.trim() || !activeCustomer?.phone || sending) return;
    const text = replyText.trim();
    setSending(true);
    try {
      await apiFetch(`/api/chats/${selectedId}/send`, {
        method: 'POST',
        body: JSON.stringify({ body: text, manualLaunch: true }),
      });
      setReplyText('');
      isNearBottomRef.current = true;
      openWhatsAppDirect(activeCustomer.phone, text);
      notify('info', 'تم فتح واتساب لإرسال الرسالة يدوياً وسُجّلت «بانتظار الإرسال اليدوي»');
      invalidateStoreQueries();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تجهيز الرسالة لواتساب');
    } finally {
      setSending(false);
    }
  }

  async function handleApproveDraft(msgId: number, manualLaunch = false) {
    if (busyMsgId === msgId) return;
    setBusyMsgId(msgId);
    try {
      const finalBody = draftEdits[msgId] ?? messages.find((m) => m.id === msgId)?.body ?? '';
      const res = await apiFetch(`/api/messages/${msgId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ body: finalBody, manualLaunch }),
      });
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[msgId];
        return next;
      });
      if (manualLaunch && activeCustomer?.phone && finalBody) {
        openWhatsAppDirect(activeCustomer.phone, finalBody);
        notify('info', 'تم فتح الرد في واتساب وسُجّل بانتظار الإرسال اليدوي');
      } else if (!res?.delivery?.delivered) {
        notify('warn', 'فشل الإرسال المباشر لعدم اتصال واتساب — بقيت الرسالة ظاهرة مع زر «إعادة الإرسال».');
      } else {
        notify('success', 'تم اعتماد وإرسال الرد بنجاح ✓');
      }
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر اعتماد المسودة');
    } finally {
      setBusyMsgId(null);
    }
  }

  async function handleRetryMessage(msgId: number) {
    if (retryingId === msgId) return;
    setRetryingId(msgId);
    try {
      const res = await apiFetch(`/api/messages/${msgId}/retry`, { method: 'POST' });
      if (!res?.delivery?.delivered) {
        notify('warn', res?.delivery?.error || 'لا يزال واتساب غير متصل — تحقق من حالة الربط ثم أعد المحاولة.');
      } else {
        notify('success', 'تمت إعادة إرسال الرسالة بنجاح ✓');
      }
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'فشلت إعادة الإرسال');
    } finally {
      setRetryingId(null);
    }
  }

  async function handleRejectDraft(msgId: number) {
    if (busyMsgId === msgId) return;
    setBusyMsgId(msgId);
    try {
      await apiFetch(`/api/messages/${msgId}/reject`, { method: 'POST' });
      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[msgId];
        return next;
      });
      notify('info', 'تم تجاهل المسودة');
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تجاهل المسودة');
    } finally {
      setBusyMsgId(null);
    }
  }

  async function toggleCustomerAi() {
    if (!activeCustomer || busyHeader) return;
    setBusyHeader(true);
    try {
      const nextEnabled = !activeCustomer.ai_enabled;
      await apiFetch(`/api/customers/${activeCustomer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ ai_enabled: nextEnabled, needs_human: nextEnabled ? 0 : activeCustomer.needs_human }),
      });
      notify('success', nextEnabled ? 'تم تفعيل البوت لهذه المحادثة ✓' : 'تم إيقاف البوت مؤقتاً (تدخل يدوي)');
      invalidateStoreQueries();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تحديث حالة البوت');
    } finally {
      setBusyHeader(false);
    }
  }

  async function changeContactType(nextType: 'customer' | 'supplier' | 'other') {
    if (!activeCustomer || busyHeader) return;
    setBusyHeader(true);
    try {
      await apiFetch(`/api/customers/${activeCustomer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ contact_type: nextType }),
      });
      notify('success', `تم التصنيف إلى: ${CONTACT_TYPE_META[nextType].label} ✓`);
      invalidateStoreQueries();
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تغيير التصنيف');
    } finally {
      setBusyHeader(false);
    }
  }

  async function handleSimulateSubmit(e: React.FormEvent) {
    e.preventDefault();
    if ((!simBody.trim() && !simFile) || simLoading) return;
    setSimLoading(true);
    try {
      const fd = new FormData();
      fd.append('name', simName);
      fd.append('phone', simPhone);
      fd.append('body', simBody);
      if (simFile) fd.append('image', simFile);
      const res = await apiFetch('/api/whatsapp/simulate', { method: 'POST', body: fd });
      setSimBody('');
      setSimFile(null);
      setShowSim(false);
      notify('success', 'تم تسجيل وتحليل الرسالة بنجاح ✓');
      invalidateStoreQueries();
      if (res.customer?.id) {
        setSelectedId(res.customer.id);
        setMobileShowThread(true);
      }
      onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تسجيل الرسالة');
    } finally {
      setSimLoading(false);
    }
  }

  async function handleImportFileChange(file: File | null) {
    setImportFile(file);
    setImportSenders([]);
    setImportPreviewCount(null);
    if (!file) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('previewOnly', 'true');
      const preview = await apiFetch('/api/chats/import', { method: 'POST', body: fd });
      setImportSenders(preview.senders || []);
      setImportPreviewCount(preview.totalCount ?? 0);
      if (!importName && preview.senders?.length === 1) {
        setImportName(preview.senders[0].name);
      }
    } catch (err: any) {
      notify('error', err?.message || 'تعذر قراءة ملف الدردشة');
    }
  }

  async function handleImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!importFile || importLoading) return;
    setImportLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', importFile);
      fd.append('name', importName);
      fd.append('phone', importPhone);
      fd.append('ownerName', importOwnerName);
      if (importContactType !== 'auto') fd.append('contact_type', importContactType);
      const res = await apiFetch('/api/chats/import', { method: 'POST', body: fd });
      notify('success', `تم أرشفة ${res.importedCount} رسالة بنجاح (تخطي ${res.skippedCount} مكررة) ✓`);
      invalidateStoreQueries();
      if (res.customer?.id) {
        setSelectedId(res.customer.id);
        setMobileShowThread(true);
      }
      onGlobalRefresh();
      setShowImport(false);
      setImportFile(null);
      setImportSenders([]);
      setImportPreviewCount(null);
    } catch (err: any) {
      notify('error', err.message || 'تعذر استيراد الملف');
    } finally {
      setImportLoading(false);
    }
  }

  async function handleApplyRedPriceToQuoted(itemId: number, draftMsgId: number, alsoConfirm = false) {
    const red = Number(quickRedVal);
    if (!red || red <= 0 || busyMsgId === draftMsgId) return;
    setBusyMsgId(draftMsgId);
    try {
      const updated = await apiFetch(`/api/order-items/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          red_price_sar: red,
          ...(alsoConfirm ? { status: 'confirmed' } : {}),
        }),
      });
      const newReply = alsoConfirm
        ? `تم اعتماد وإضافة *${updated.title}* إلى سلتك يا غالية ✅🌸\n❤️ السعر الأحمر: ${updated.red_price_sar} ر.س\n💵 السعر النهائي شامل العمولة والشحن: *${fmtSar(updated.unit_sell_sar)} (${fmtYer(updated.unit_sell_yer)})*`
        : `أهلاً بكِ يا غالية 🌸\n🛍️ المنتج: ${updated.title}\n❤️ السعر الأحمر: ${updated.red_price_sar} ر.س\n💰 السعر النهائي شامل العمولة والشحن: *${fmtSar(updated.unit_sell_sar)} (${fmtYer(updated.unit_sell_yer)})*\n\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* مع المقاس واللون ✨`;
      setDraftEdits((prev) => ({ ...prev, [draftMsgId]: newReply }));
      setPricingItemId(null);
      setQuickRedVal('');
      notify('success', alsoConfirm ? 'تم التسعير وإضافة القطعة للسلة ✓' : 'تم تحديث السعر في المسودة ✓');
      invalidateStoreQueries();
      if (alsoConfirm) onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تطبيق السعر');
    } finally {
      setBusyMsgId(null);
    }
  }

  async function handleApplyCatalogToQuoted(itemId: number, draftMsgId: number, alsoConfirm = false) {
    const catalogId = selectedCatalogByItem[itemId];
    if (!catalogId || busyMsgId === draftMsgId) return;
    setBusyMsgId(draftMsgId);
    try {
      const updated = await apiFetch(`/api/order-items/${itemId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          catalog_item_id: Number(catalogId),
          ...(alsoConfirm ? { status: 'confirmed' } : {}),
        }),
      });
      const newReply = alsoConfirm
        ? `تم اعتماد وإضافة *${updated.title}* (${updated.supplier_name}) إلى سلتك ✅🌸\n💵 السعر: *${fmtSar(updated.unit_sell_sar)} (${fmtYer(updated.unit_sell_yer)})*`
        : `أهلاً بكِ يا غالية 🌸\n🛍️ ${updated.title} (${updated.supplier_name})\n💰 السعر: *${fmtSar(updated.unit_sell_sar)} (${fmtYer(updated.unit_sell_yer)})*\n\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* فوراً ✨`;
      setDraftEdits((prev) => ({ ...prev, [draftMsgId]: newReply }));
      notify('success', 'تم تطبيق سعر الكتالوج وتحديث الرد ✓');
      invalidateStoreQueries();
      if (alsoConfirm) onGlobalRefresh();
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تطبيق منتج الكتالوج');
    } finally {
      setBusyMsgId(null);
    }
  }

  async function handleAnalyzeMessageImage(msgId: number) {
    setAnalyzingMsgId(msgId);
    try {
      const res = await apiFetch('/api/ai/analyze-image', {
        method: 'POST',
        body: JSON.stringify({ messageId: msgId }),
      });
      setImageInsights((prev) => ({ ...prev, [msgId]: res }));
      const nextDraft = messages.find((m) => m.id > msgId && m.status === 'draft');
      if (nextDraft && res.suggestedReply && res.pricing) {
        setDraftEdits((prev) => ({ ...prev, [nextDraft.id]: res.suggestedReply }));
      }
    } catch (err: any) {
      notify('error', err?.message || 'تعذر تحليل الصورة');
    } finally {
      setAnalyzingMsgId(null);
    }
  }

  function renderMedia(m: ChatMessage) {
    if (!m.media_url && (!m.media_type || m.media_type === 'text')) return null;

    if ((m.media_type === 'image' || m.media_type === 'sticker') && m.media_url) {
      return (
        <div className="relative group mb-2 inline-block">
          <img
            src={m.media_url}
            alt={m.media_name || 'صورة'}
            onClick={() => setLightboxUrl(m.media_url)}
            className={`rounded-xl object-contain border border-slate-200 bg-slate-50 cursor-pointer ${
              m.media_type === 'sticker' ? 'max-h-32' : 'max-h-56'
            }`}
          />
          <button
            type="button"
            onClick={() => setLightboxUrl(m.media_url)}
            className="absolute bottom-2 left-2 bg-slate-900/70 text-white p-1.5 rounded-lg opacity-80 hover:opacity-100 cursor-pointer"
            title="تكبير الصورة"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      );
    }

    if (m.media_type === 'audio' && m.media_url) {
      return (
        <div className="mb-2">
          <audio controls preload="metadata" src={m.media_url} className="w-full max-w-[260px] h-9" />
        </div>
      );
    }

    if (m.media_type === 'video' && m.media_url) {
      return (
        <div className="mb-2">
          <video controls preload="metadata" src={m.media_url} className="rounded-xl max-h-56 w-full bg-black" />
        </div>
      );
    }

    if (m.media_type === 'document' && m.media_url) {
      return (
        <a
          href={m.media_url}
          download={m.media_name || 'file'}
          target="_blank"
          rel="noreferrer"
          className="mb-2 flex items-center gap-2.5 p-2.5 rounded-xl bg-slate-100/90 hover:bg-slate-200/80 text-slate-800 border border-slate-200 text-xs font-bold"
        >
          <FileText className="w-4 h-4 text-rose-600 shrink-0" />
          <span className="truncate flex-1">{m.media_name || 'مستند مرفق'}</span>
          <Download className="w-4 h-4 text-slate-500 shrink-0" />
        </a>
      );
    }

    return null;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">أرشيف محادثات الواتساب والبوت الذكي</h1>
          <p className="text-xs text-slate-500">
            حفظ وأرشفة كاملة لجميع المحادثات والصور والصوتيات والفيديو والملفات — تبقى محفوظة حتى لو حُذفت أو عُدِّلت في واتساب
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PageRefreshBar
            updatedAt={Math.max(chatsQuery.dataUpdatedAt || 0, threadQuery.dataUpdatedAt || 0)}
            isFetching={chatsQuery.isFetching || threadQuery.isFetching}
            onRefresh={handleRefreshAll}
          />
          <button
            type="button"
            onClick={() => setShowImport(true)}
            className="flex items-center gap-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 px-3.5 py-2 rounded-xl text-xs font-bold shadow-xs cursor-pointer"
          >
            <Upload className="w-4 h-4 text-rose-600" />
            استيراد محادثة (.txt)
          </button>
          <button
            type="button"
            onClick={() => {
              if (activeCustomer) {
                setSimName(activeCustomer.name);
                setSimPhone(activeCustomer.phone);
              } else {
                setSimName('');
                setSimPhone('');
              }
              setShowSim(true);
            }}
            className="flex items-center gap-2 bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-xl text-xs font-bold shadow-sm cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            تسجيل رسالة / طلب
          </button>
        </div>
      </div>

      {/* Archive Summary Strip */}
      {archiveStats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="bg-white rounded-xl border border-slate-200/80 px-3.5 py-2.5 flex items-center gap-2.5">
            <Archive className="w-4 h-4 text-rose-600 shrink-0" />
            <div>
              <div className="text-[11px] text-slate-500">إجمالي الرسائل المؤرشفة</div>
              <div className="text-sm font-extrabold text-slate-900">{archiveStats.totalMessages} رسالة</div>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200/80 px-3.5 py-2.5 flex items-center gap-2.5">
            <ImageIcon className="w-4 h-4 text-indigo-600 shrink-0" />
            <div>
              <div className="text-[11px] text-slate-500">صور ووسائط وملفات</div>
              <div className="text-sm font-extrabold text-slate-900">{archiveStats.mediaCount} ملف</div>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200/80 px-3.5 py-2.5 flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <div>
              <div className="text-[11px] text-slate-500">حُذفت من واتساب ومحتفظ بها</div>
              <div className="text-sm font-extrabold text-amber-700">{archiveStats.deletedPreservedCount} رسالة</div>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200/80 px-3.5 py-2.5 flex items-center gap-2.5">
            <History className="w-4 h-4 text-emerald-600 shrink-0" />
            <div>
              <div className="text-[11px] text-slate-500">رسائل معدّلة / مستوردة</div>
              <div className="text-sm font-extrabold text-slate-900">
                {archiveStats.editedCount} معدّلة • {archiveStats.historyCount} سجل
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Chat Container (P2-7: Mobile Master-Detail list first, then full-screen thread with Back button) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden min-h-[600px]">
        {/* Customers Chat Sidebar */}
        <div
          className={`${
            mobileShowThread ? 'hidden lg:flex' : 'flex'
          } lg:col-span-4 border-b lg:border-b-0 lg:border-l border-slate-200 flex-col max-h-[680px]`}
        >
          <div className="p-3 border-b border-slate-100 bg-slate-50/70 space-y-2">
            {/* Contact Classification Tabs */}
            <div className="grid grid-cols-4 gap-1 bg-slate-200/70 p-1 rounded-xl">
              {[
                { id: 'all', label: `الكل (${archiveStats?.typeCounts?.all ?? chats.length})` },
                { id: 'customer', label: `🛍️ زبونات (${archiveStats?.typeCounts?.customer ?? 0})` },
                { id: 'supplier', label: `🏪 تجار (${archiveStats?.typeCounts?.supplier ?? 0})` },
                { id: 'other', label: `💬 أخرى (${archiveStats?.typeCounts?.other ?? 0})` },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setContactTypeTab(t.id as any)}
                  className={`py-1.5 px-1 rounded-lg text-[10px] font-extrabold transition cursor-pointer truncate ${
                    contactTypeTab === t.id ? 'bg-white text-rose-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="بحث في الأرشيف (اسم، رقم، أو نص رسالة)..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white pr-8 pl-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {[
                { id: 'all', label: `الكل (${chats.length})` },
                { id: 'drafts', label: 'مسودات' },
                { id: 'deleted', label: 'محذوفة محفوظة' },
                { id: 'media', label: 'وسائط' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setChatFilter(f.id as any)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    chatFilter === f.id ? 'bg-rose-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto custom-scroll divide-y divide-slate-100">
            {chats.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-400">
                لا توجد محادثات مطابقة. ستُؤرشف جميع المحادثات تلقائياً عند ربط واتساب أو استيراد سجل محادثة.
              </div>
            )}
            {chats.map((c) => {
              const cType = c.contact_type || 'customer';
              const meta = CONTACT_TYPE_META[cType];
              const unread = Number(c.unread_count || 0);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(c.id);
                    setThreadSearch('');
                    setMobileShowThread(true);
                  }}
                  className={`w-full text-right p-3.5 transition flex items-start gap-3 cursor-pointer ${
                    selectedId === c.id ? 'bg-rose-50/80' : 'hover:bg-slate-50'
                  }`}
                >
                  <div
                    className={`w-10 h-10 rounded-full bg-gradient-to-br ${meta.avatarClass} text-white font-bold text-sm flex items-center justify-center shrink-0 relative`}
                  >
                    {cType === 'customer' && c.bag_number ? `#${c.bag_number}` : cType === 'supplier' ? <Store className="w-4 h-4" /> : '💬'}
                    {unread > 0 && (
                      <span
                        className="absolute -top-1 -left-1 min-w-[20px] h-5 px-1 rounded-full bg-emerald-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white"
                        title="رسائل غير مقروءة"
                      >
                        {unread > 99 ? '99+' : unread}
                      </span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold text-sm text-slate-900 truncate">{c.name}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        {Boolean(c.needs_human) && (
                          <span className="bg-rose-600 text-white text-[10px] font-extrabold px-1.5 py-0.5 rounded-full">
                            🙋 تطلبك
                          </span>
                        )}
                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${meta.badgeClass}`}>
                          {meta.shortLabel}
                        </span>
                        {Number(c.deleted_count || 0) > 0 && (
                          <span className="bg-red-100 text-red-700 text-[10px] font-extrabold px-1.5 py-0.5 rounded-full" title="رسائل محذوفة من واتساب ومحتفظ بها">
                            🗑️ {c.deleted_count}
                          </span>
                        )}
                        {Number(c.draft_count || 0) > 0 && (
                          <span className="bg-amber-100 text-amber-800 text-[10px] font-extrabold px-2 py-0.5 rounded-full">
                            {c.draft_count}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-xs text-slate-500 truncate mt-0.5">
                      {c.last_message || c.phone || 'محادثة واتساب'}
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1 text-[10px] text-slate-400">
                      <span className="truncate">
                        {c.phone || 'بدون رقم ظاهر بعد'}
                        {Number(c.total_messages || 0) > 0 && ` • ${c.total_messages} رسالة`}
                        {cType === 'customer' && !c.ai_enabled && (
                          <span className="text-amber-600 font-bold"> • البوت متوقف</span>
                        )}
                      </span>
                      {c.last_message_at && (
                        <span className="shrink-0">{formatLocalDateTimeDisplay(c.last_message_at)}</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Conversation Panel */}
        <div
          className={`${
            mobileShowThread ? 'flex' : 'hidden lg:flex'
          } lg:col-span-8 flex-col max-h-[680px] min-h-[540px] bg-[#f7f4f2]`}
        >
          {!activeCustomer ? (
            <div className="flex-1 flex items-center justify-center text-slate-400 text-sm p-6 text-center">
              اختاري محادثة من القائمة
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="p-3.5 bg-white border-b border-slate-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    {/* P2-7: Mobile Back Button */}
                    <button
                      type="button"
                      onClick={() => setMobileShowThread(false)}
                      className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-extrabold cursor-pointer shrink-0"
                    >
                      <ArrowRight className="w-4 h-4" />
                      رجوع للقائمة
                    </button>

                    <div
                      className={`w-10 h-10 rounded-full font-extrabold flex items-center justify-center shrink-0 ${
                        (activeCustomer.contact_type || 'customer') === 'supplier'
                          ? 'bg-purple-100 text-purple-700'
                          : (activeCustomer.contact_type || 'customer') === 'other'
                          ? 'bg-slate-200 text-slate-700'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {(activeCustomer.contact_type || 'customer') === 'customer' && activeCustomer.bag_number
                        ? `#${activeCustomer.bag_number}`
                        : (activeCustomer.contact_type || 'customer') === 'supplier'
                        ? <Store className="w-5 h-5" />
                        : '💬'}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold text-slate-900 text-sm truncate">{activeCustomer.name}</span>
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                            CONTACT_TYPE_META[activeCustomer.contact_type || 'customer'].badgeClass
                          }`}
                        >
                          {CONTACT_TYPE_META[activeCustomer.contact_type || 'customer'].label}
                          {activeCustomer.classification_source === 'manual' ? ' (يدوي)' : ' (ذكي)'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500">
                        {activeCustomer.phone || 'رقم الهاتف غير ظاهر بعد من واتساب'}
                        {(activeCustomer.contact_type || 'customer') === 'customer' && (
                          <>
                            {' '}• السلة: {activeCustomer.totals?.confirmed_count || 0} قطع • المتبقي:{' '}
                            <strong className="text-rose-600">
                              {fmtSar(activeCustomer.totals?.remaining_sar)} ({fmtYer(activeCustomer.totals?.remaining_yer)})
                            </strong>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {activeCustomer.phone && !activeCustomer.phone.startsWith('import_') && (
                      <button
                        type="button"
                        onClick={() => openWhatsAppDirect(activeCustomer.phone, '')}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition cursor-pointer"
                      >
                        <MessageCircle className="w-4 h-4" />
                        فتح في واتساب
                      </button>
                    )}
                    {(activeCustomer.contact_type || 'customer') === 'customer' && (
                      <button
                        type="button"
                        disabled={busyHeader}
                        onClick={toggleCustomerAi}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                          activeCustomer.ai_enabled
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100'
                            : 'bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100'
                        }`}
                      >
                        {activeCustomer.ai_enabled ? (
                          <>
                            <PauseCircle className="w-4 h-4" />
                            البوت مفعّل (اضغطي للإيقاف)
                          </>
                        ) : (
                          <>
                            <PlayCircle className="w-4 h-4" />
                            البوت متوقف (تدخل يدوي)
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {Boolean(activeCustomer.needs_human) && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4 text-rose-600 shrink-0" />
                      الزبونة طلبت التحدث معكِ مباشرة — تم إيقاف البوت تلقائياً لهذه المحادثة.
                    </span>
                    <button
                      type="button"
                      disabled={busyHeader}
                      onClick={toggleCustomerAi}
                      className="bg-white border border-rose-200 text-rose-700 px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer shrink-0"
                    >
                      إعادة تشغيل البوت
                    </button>
                  </div>
                )}

                {/* 1-Click Manual Contact Classification Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-bold text-slate-500">تصنيف يدوي سريع:</span>
                    {(['customer', 'supplier', 'other'] as const).map((ct) => {
                      const activeType = (activeCustomer.contact_type || 'customer') === ct;
                      return (
                        <button
                          key={ct}
                          type="button"
                          disabled={busyHeader}
                          onClick={() => changeContactType(ct)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition cursor-pointer disabled:opacity-50 ${
                            activeType
                              ? ct === 'customer'
                                ? 'bg-rose-600 text-white border-rose-600'
                                : ct === 'supplier'
                                ? 'bg-purple-600 text-white border-purple-600'
                                : 'bg-slate-800 text-white border-slate-800'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {CONTACT_TYPE_META[ct].shortLabel}
                        </button>
                      );
                    })}
                  </div>
                  {(activeCustomer.contact_type || 'customer') !== 'customer' && (
                    <span className="text-[11px] font-semibold text-purple-700">
                      {activeCustomer.contact_type === 'supplier'
                        ? '🏪 في قائمة التجار — لا يرد البوت تلقائياً'
                        : '💬 محادثة أخرى — البوت متوقف تلقائياً'}
                    </span>
                  )}
                </div>

                {/* Search inside this thread */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="بحث داخل رسائل هذه المحادثة..."
                    value={threadSearch}
                    onChange={(e) => setThreadSearch(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 pr-8 pl-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-rose-500"
                  />
                </div>
              </div>

              {/* Messages Feed */}
              <div
                ref={feedRef}
                onScroll={handleFeedScroll}
                className="flex-1 overflow-y-auto custom-scroll p-4 space-y-3"
              >
                {messages.map((m) => {
                  const isIn = m.direction === 'in';
                  const isDraft = m.status === 'draft';
                  const isRevoked = Boolean(m.is_deleted_remote);
                  const isEdited = Boolean(m.is_edited);
                  let parsedAnalysis: any = null;
                  try {
                    if (m.ai_analysis_json) parsedAnalysis = JSON.parse(m.ai_analysis_json);
                  } catch {
                    // ignore
                  }

                  if (m.status === 'rejected') return null;

                  return (
                    <div key={m.id} className={`flex ${isIn ? 'justify-start' : 'justify-end'}`}>
                      <div
                        className={`max-w-[88%] rounded-2xl p-3.5 shadow-sm ${
                          isRevoked
                            ? isIn
                              ? 'bg-red-50 text-slate-800 rounded-tr-none border-2 border-red-200'
                              : 'bg-emerald-700 text-white rounded-tl-none border-2 border-red-300'
                            : isIn
                            ? 'bg-white text-slate-800 rounded-tr-none border border-slate-200/80'
                            : isDraft
                            ? 'bg-amber-50 text-slate-800 border-2 border-amber-300 rounded-tl-none w-full max-w-[92%]'
                            : 'bg-emerald-600 text-white rounded-tl-none'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] mb-1 opacity-85">
                          {isIn ? <User className="w-3 h-3" /> : m.is_ai ? <Bot className="w-3 h-3" /> : <ShoppingBag className="w-3 h-3" />}
                          <span className="font-bold">
                            {isIn ? activeCustomer.name : isDraft ? 'مسودة رد ذكي (بانتظار موافقتك)' : m.is_ai ? 'البوت الذكي' : 'أنتِ'}
                          </span>
                          <span>• {formatLocalDateTimeDisplay(m.created_at)}</span>
                          {Boolean(m.is_history) && (
                            <span className="px-1.5 py-0.2 rounded bg-black/10 text-[10px]">أرشيف</span>
                          )}
                        </div>

                        {isRevoked && (
                          <div className="mb-1.5 px-2 py-1 rounded-lg bg-red-600 text-white text-[10px] font-extrabold inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            حُذفت من واتساب — محفوظة بالأرشيف ({m.deleted_at ? formatLocalDateTimeDisplay(m.deleted_at) : 'مؤرشفة'})
                          </div>
                        )}

                        {renderMedia(m)}

                        {m.media_type === 'image' && m.media_url && isIn && (
                          <div className="mb-2 space-y-1.5">
                            <button
                              type="button"
                              disabled={analyzingMsgId === m.id}
                              onClick={() => handleAnalyzeMessageImage(m.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                            >
                              {analyzingMsgId === m.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Sparkles className="w-3 h-3" />
                              )}
                              {analyzingMsgId === m.id ? 'جاري تحليل الصورة...' : 'تحليل الصورة بالذكاء الاصطناعي'}
                            </button>

                            {imageInsights[m.id] && (
                              <div className="p-2 rounded-xl bg-indigo-50/80 border border-indigo-200 text-[11px] text-slate-800 space-y-1">
                                {imageInsights[m.id].productTitle && (
                                  <div className="font-bold">
                                    🛍️ {imageInsights[m.id].productTitle}
                                    {imageInsights[m.id].sku ? (
                                      <span className="font-mono text-rose-600 mr-1">({imageInsights[m.id].sku})</span>
                                    ) : null}
                                  </div>
                                )}
                                {imageInsights[m.id].visualDescriptionAr && (
                                  <div className="text-slate-600">{imageInsights[m.id].visualDescriptionAr}</div>
                                )}
                                {imageInsights[m.id].matchedCatalog && (
                                  <div className="text-emerald-800 font-bold">
                                    ✅ مطابق بالكتالوج: {imageInsights[m.id].matchedCatalog.title} ({fmtSar(imageInsights[m.id].matchedCatalog.sell_sar)} / {fmtYer(imageInsights[m.id].matchedCatalog.sell_yer)})
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-2">
                                  {imageInsights[m.id].sheinSearchUrl && (
                                    <a
                                      href={imageInsights[m.id].sheinSearchUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1 text-rose-700 font-bold underline"
                                    >
                                      بحث في شي إن <ExternalLink className="w-3 h-3" />
                                    </a>
                                  )}
                                  {imageInsights[m.id].needsGeminiKey && (
                                    <span className="text-amber-700">فعّلي القراءة الذكية للصور من الإعدادات لقراءة التفاصيل تلقائياً</span>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {isDraft ? (
                          <div className="space-y-2.5">
                            {parsedAnalysis?.needs_red_price && parsedAnalysis?.quoted_item_id && (
                              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs space-y-2">
                                {(parsedAnalysis.product_title || parsedAnalysis.sku || parsedAnalysis.sheinSearchUrl) && (
                                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-rose-200/70">
                                    <div className="text-[11px] font-bold text-slate-800 truncate">
                                      {parsedAnalysis.product_title || 'منتج بانتظار التسعير'}
                                      {parsedAnalysis.sku ? <span className="font-mono text-rose-600 mr-1">({parsedAnalysis.sku})</span> : null}
                                    </div>
                                    {(parsedAnalysis.sheinSearchUrl || parsedAnalysis.sku || parsedAnalysis.product_title) && (
                                      <a
                                        href={
                                          parsedAnalysis.sheinSearchUrl ||
                                          buildSheinSearchUrl(parsedAnalysis.sku || parsedAnalysis.product_title)
                                        }
                                        target="_blank"
                                        rel="noreferrer"
                                        className="inline-flex items-center gap-1 bg-white hover:bg-rose-100 text-rose-700 border border-rose-200 px-2 py-1 rounded-lg text-[11px] font-bold shrink-0"
                                      >
                                        فتح بحث شي إن <ExternalLink className="w-3 h-3" />
                                      </a>
                                    )}
                                  </div>
                                )}

                                <div className="font-bold text-rose-800 flex items-center gap-1">
                                  <DollarSign className="w-3.5 h-3.5" />
                                  أدخلي السعر الأحمر من شي إن لحساب الرد بالريال السعودي واليمني:
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <input
                                    type="number"
                                    step="0.01"
                                    placeholder="السعر الأحمر (ر.س) مثلاً 55"
                                    value={pricingItemId === parsedAnalysis.quoted_item_id ? quickRedVal : ''}
                                    onFocus={() => setPricingItemId(parsedAnalysis.quoted_item_id)}
                                    onChange={(e) => {
                                      setPricingItemId(parsedAnalysis.quoted_item_id);
                                      setQuickRedVal(e.target.value);
                                    }}
                                    className="flex-1 min-w-[120px] bg-white border border-rose-200 rounded-lg px-2.5 py-1.5 text-xs"
                                  />
                                  <button
                                    type="button"
                                    disabled={busyMsgId === m.id}
                                    onClick={() => handleApplyRedPriceToQuoted(parsedAnalysis.quoted_item_id, m.id, false)}
                                    className="bg-rose-600 text-white px-2.5 py-1.5 rounded-lg font-bold hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                                  >
                                    احسبي وحدّثي الرد
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyMsgId === m.id}
                                    onClick={() => handleApplyRedPriceToQuoted(parsedAnalysis.quoted_item_id, m.id, true)}
                                    className="bg-emerald-600 text-white px-2.5 py-1.5 rounded-lg font-bold hover:bg-emerald-700 cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
                                  >
                                    <ShoppingCart className="w-3 h-3" />
                                    تسعير + للسلة
                                  </button>
                                </div>

                                {catalogItems.length > 0 && (
                                  <div className="pt-1.5 border-t border-rose-200/70 space-y-1">
                                    <div className="text-[11px] font-bold text-purple-900 flex items-center gap-1">
                                      <Store className="w-3 h-3" />
                                      أو اختاري المنتج مباشرة من كتالوج التجار:
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                      <select
                                        value={selectedCatalogByItem[parsedAnalysis.quoted_item_id] || ''}
                                        onChange={(e) =>
                                          setSelectedCatalogByItem((prev) => ({
                                            ...prev,
                                            [parsedAnalysis.quoted_item_id]: e.target.value,
                                          }))
                                        }
                                        className="flex-1 min-w-[140px] bg-white border border-purple-200 rounded-lg px-2 py-1 text-[11px]"
                                      >
                                        <option value="">-- اختاري من الكتالوج --</option>
                                        {catalogItems.map((ci) => (
                                          <option key={ci.id} value={ci.id}>
                                            {ci.title} ({ci.supplier_name}) — {ci.sell_sar} ر.س
                                          </option>
                                        ))}
                                      </select>
                                      <button
                                        type="button"
                                        disabled={!selectedCatalogByItem[parsedAnalysis.quoted_item_id] || busyMsgId === m.id}
                                        onClick={() => handleApplyCatalogToQuoted(parsedAnalysis.quoted_item_id, m.id, true)}
                                        className="bg-purple-600 hover:bg-purple-700 text-white px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer disabled:opacity-40"
                                      >
                                        تطبيق وإضافة للسلة
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}

                            <textarea
                              rows={4}
                              value={draftEdits[m.id] ?? m.body}
                              onChange={(e) => setDraftEdits((prev) => ({ ...prev, [m.id]: e.target.value }))}
                              className="w-full bg-white border border-amber-200 rounded-xl p-2.5 text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-amber-400"
                            />
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={busyMsgId === m.id}
                                onClick={() => handleApproveDraft(m.id, false)}
                                className="flex-1 flex items-center justify-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white py-2 px-3 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                <Check className="w-4 h-4" />
                                {busyMsgId === m.id ? 'جاري الإرسال...' : 'اعتماد وإرسال للزبونة'}
                              </button>
                              {activeCustomer.phone && (
                                <button
                                  type="button"
                                  disabled={busyMsgId === m.id}
                                  onClick={() => handleApproveDraft(m.id, true)}
                                  className="px-3 py-2 bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-50 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                                  title="فتح في واتساب لإرسالها يدوياً"
                                >
                                  إرسال يدوي بواتساب
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyMsgId === m.id}
                                onClick={() => handleRejectDraft(m.id)}
                                className="px-3 py-2 bg-white border border-red-200 text-red-600 hover:bg-red-50 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="text-sm whitespace-pre-line leading-relaxed">{m.body}</div>
                            {!isIn && (
                              <div className="mt-2 pt-1.5 border-t border-white/20 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <span className="font-bold">
                                  {m.status === 'pending' && '⏳ قيد الإرسال...'}
                                  {m.status === 'sent' && '✓ مرسلة'}
                                  {m.status === 'delivered' && '✓✓ وصلت'}
                                  {m.status === 'read' && '✓✓ مقروءة'}
                                  {m.status === 'manual_pending' && '⏳ بانتظار الإرسال اليدوي في واتساب'}
                                  {m.status === 'failed' && `⚠️ فشل الإرسال${m.send_error ? ` (${m.send_error})` : ''}`}
                                </span>

                                {(m.status === 'failed' || m.status === 'manual_pending') && (
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={retryingId === m.id}
                                      onClick={() => handleRetryMessage(m.id)}
                                      className="inline-flex items-center gap-1 bg-white text-rose-700 hover:bg-rose-50 px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer disabled:opacity-50"
                                    >
                                      <RefreshCw className={`w-3 h-3 ${retryingId === m.id ? 'animate-spin' : ''}`} />
                                      إعادة الإرسال
                                    </button>
                                    {activeCustomer.phone && (
                                      <button
                                        type="button"
                                        onClick={() => openWhatsAppDirect(activeCustomer.phone, m.body)}
                                        className="inline-flex items-center gap-1 bg-emerald-900/40 hover:bg-emerald-900/60 text-white px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer"
                                      >
                                        فتح في واتساب
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                            {isEdited && m.original_body && (
                              <div className="mt-1.5 pt-1.5 border-t border-black/10 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedEdits((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                                  }
                                  className="underline font-bold opacity-85 hover:opacity-100 cursor-pointer"
                                >
                                  {expandedEdits[m.id] ? 'إخفاء النص الأصلي ▴' : '✏️ عُدّلت الرسالة — عرض النص الأصلي ▾'}
                                </button>
                                {expandedEdits[m.id] && (
                                  <div className="mt-1 p-2 rounded-lg bg-black/10 text-xs whitespace-pre-line">
                                    <strong>الأصل:</strong> {m.original_body}
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={endRef} />
              </div>

              {/* Manual Reply Bar */}
              <form onSubmit={handleSendManual} className="p-3 bg-white border-t border-slate-200 flex items-center gap-2">
                <input
                  type="text"
                  placeholder="اكتبي رداً يدوياً للزبونة..."
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
                <button
                  type="submit"
                  disabled={sending || !replyText.trim()}
                  className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  {sending ? 'جاري...' : 'إرسال'}
                </button>
                {activeCustomer.phone && (
                  <button
                    type="button"
                    disabled={sending || !replyText.trim()}
                    onClick={handleSendViaWhatsAppApp}
                    className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 px-3 py-2.5 rounded-xl text-xs font-bold disabled:opacity-40 cursor-pointer shrink-0"
                    title="فتح الرسالة في واتساب لإرسالها يدوياً"
                  >
                    يدوي بواتساب
                  </button>
                )}
              </form>
            </>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 bg-slate-900/80 z-50 flex items-center justify-center p-4"
        >
          <div className="relative max-w-3xl max-h-[90vh]">
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              className="absolute -top-3 -left-3 bg-white text-slate-900 p-2 rounded-full shadow-lg cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
            <img src={lightboxUrl} alt="معاينة كاملة" className="max-h-[85vh] rounded-2xl shadow-2xl bg-white" />
          </div>
        </div>
      )}

      {/* Import Exported WhatsApp Chat (.txt) Modal */}
      {showImport && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">استيراد محادثة واتساب محفوظة (.txt)</h3>
              <button type="button" onClick={() => setShowImport(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              من واتساب: افتحي أي محادثة ← القائمة (⋮) ← المزيد ← <strong>تصدير الدردشة</strong> ← بدون وسائط، ثم اختاري ملف <code>.txt</code> هنا لأرشفة كل الرسائل والتواريخ داخل البرنامج.
            </p>
            <form onSubmit={handleImportSubmit} className="space-y-3">
              <label className="flex items-center gap-2 border border-dashed border-slate-300 rounded-xl p-3.5 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer">
                <Upload className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{importFile ? importFile.name : 'اختاري ملف الدردشة (.txt)...'}</span>
                <input
                  type="file"
                  accept=".txt,text/plain"
                  className="hidden"
                  onChange={(e) => handleImportFileChange(e.target.files?.[0] || null)}
                />
              </label>

              {importPreviewCount !== null && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
                  <div className="font-bold text-slate-800">تم العثور على {importPreviewCount} رسالة صالحة للأرشفة</div>
                  {importSenders.length > 0 && (
                    <div className="text-slate-600">
                      المرسلون: {importSenders.map((s) => `${s.name} (${s.count})`).join(' • ')}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">اسم جهة الاتصال</label>
                  <input
                    placeholder="مثلاً: اسم الزبونة أو التاجر"
                    value={importName}
                    onChange={(e) => setImportName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">رقم الواتساب (اختياري)</label>
                  <input
                    placeholder="96777..."
                    value={importPhone}
                    onChange={(e) => setImportPhone(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">اسمك في واتساب (لتمييز رسائلك الصادرة)</label>
                {importSenders.length > 1 ? (
                  <select
                    value={importOwnerName}
                    onChange={(e) => setImportOwnerName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  >
                    <option value="">-- اختاري اسم حسابكِ من القائمة --</option>
                    {importSenders.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({s.count} رسالة)
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    placeholder="اسم حسابك في واتساب كما يظهر في الملف"
                    value={importOwnerName}
                    onChange={(e) => setImportOwnerName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">تصنيف المحادثة</label>
                <select
                  value={importContactType}
                  onChange={(e) => setImportContactType(e.target.value as any)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="auto">تصنيف تلقائي ذكي من محتوى الرسائل</option>
                  <option value="customer">🛍️ زبونة</option>
                  <option value="supplier">🏪 تاجر / مورد</option>
                  <option value="other">💬 محادثة أخرى</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={importLoading || !importFile}
                className="w-full bg-rose-600 hover:bg-rose-700 text-white py-2.5 rounded-xl font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {importLoading ? 'جاري الأرشفة...' : 'أرشفة المحادثة كاملة في البرنامج'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Log New Customer Message / Order Modal */}
      {showSim && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-900">تسجيل رسالة أو طلب زبونة</h3>
              <button type="button" onClick={() => setShowSim(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSimulateSubmit} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">اسم الزبونة</label>
                  <input
                    required
                    placeholder="اسم الزبونة"
                    value={simName}
                    onChange={(e) => setSimName(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">رقم الواتساب</label>
                  <input
                    required
                    placeholder="9677..."
                    value={simPhone}
                    onChange={(e) => setSimPhone(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">نص الرسالة أو رابط المنتج</label>
                <textarea
                  rows={3}
                  placeholder="أدخلي نص طلب الزبونة أو رابط شي إن أو استفسارها..."
                  value={simBody}
                  onChange={(e) => setSimBody(e.target.value)}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">إرفاق صورة أو ملف المنتج (اختياري)</label>
                <label className="flex items-center gap-2 border border-dashed border-slate-300 rounded-xl p-3 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer">
                  <ImageIcon className="w-4 h-4 text-rose-500" />
                  <span>{simFile ? simFile.name : 'اختاري صورة أو ملف...'}</span>
                  <input
                    type="file"
                    accept="image/*,audio/*,video/*,.pdf,.xlsx,.docx,.txt"
                    className="hidden"
                    onChange={(e) => setSimFile(e.target.files?.[0] || null)}
                  />
                </label>
              </div>

              <button
                type="submit"
                disabled={simLoading}
                className="w-full bg-rose-600 hover:bg-rose-700 text-white py-2.5 rounded-xl font-bold text-sm cursor-pointer disabled:opacity-50"
              >
                {simLoading ? 'جاري التحليل وتجهيز الرد...' : 'حفظ وتحليل الطلب'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
