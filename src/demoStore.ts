import {
  ArchiveStats,
  Batch,
  CatalogItem,
  ChatMessage,
  Customer,
  DashboardData,
  MessageDeliveryStatus,
  OrderItem,
  SettingsMap,
  WhatsAppStatus,
} from './types';
import {
  isNativeAndroid,
  fetchNativeWhatsAppStatus,
  requestNativeReconnect,
  requestNativePairingCode,
  requestNativeQrConnect,
  disconnectNativeWhatsApp,
  sendNativeWhatsAppMessage,
  fetchNativeMediaAsBase64,
  restoreNativeMediaFile,
  syncNativeAutoReplyConfig,
  IncomingNativeMessage,
} from './nativeWhatsApp';
import { parseWhatsAppExportText } from './utils/whatsappExportParser';
import { classifyContactFromContent, ContactType } from './utils/contactClassifier';
import {
  analyzeProductWithGeminiClient,
  buildSheinSearchUrl,
  GeminiProductAnalysis,
} from './utils/geminiClient';
import {
  calculateSheinPricing,
  computeCustomerTotals,
  computeBatchMetrics,
  computeDashboardFinancials,
  normalizePaymentAmounts,
  buildQuoteReplyAr,
  buildInvoiceTextAr,
  buildOrderStatusReplyAr,
  buildFinancialReports,
  formatDualPrice,
  isValidConfirmedPrice,
} from '../shared/accounting.mjs';
import {
  matchCatalogSmart,
  detectCustomerIntent,
  buildNumberedOptionsReplyAr,
  buildHumanHandoffReplyAr,
  buildRejectionReplyAr,
  buildAmbiguousConfirmReplyAr,
} from '../shared/botNlu.mjs';
import {
  PhoneStoreState,
  PHONE_SECRET_KEYS,
  createDefaultSettings,
  createEmptyPhoneState,
  listAutoBackupsFromState,
  mutatePhoneStore,
  normalizePhoneStrict,
  readDeviceMediaFileAsBase64,
  readPhoneStore,
  saveMediaFileOnDevice,
  setSimulateStorageFailure,
} from './storage/phoneSqlite';

type NativeSenderFn = typeof sendNativeWhatsAppMessage;
let customSenderForTest: NativeSenderFn | null = null;

export function setNativeSenderForTest(fn: NativeSenderFn | null) {
  customSenderForTest = fn;
}

export function setSimulateStorageFailureForTest(fail: boolean) {
  setSimulateStorageFailure(fail);
}

async function sendPhoneWhatsApp(opts: Parameters<typeof sendNativeWhatsAppMessage>[0]) {
  if (customSenderForTest) {
    return customSenderForTest(opts);
  }
  return sendNativeWhatsAppMessage(opts);
}

// P1-E4: Polite auto-reply rate limiter
let autoReplyTimestamps: number[] = [];
let lastAutoReplyAt = 0;

function acquirePhoneAutoReplySlot(): { allowed: boolean; waitMs: number } {
  const now = Date.now();
  autoReplyTimestamps = autoReplyTimestamps.filter((t) => now - t < 60_000);
  if (autoReplyTimestamps.length >= 18) {
    return { allowed: false, waitMs: 0 };
  }
  const minGapMs = customSenderForTest ? 25 : 1200;
  const elapsed = now - lastAutoReplyAt;
  const waitMs = elapsed < minGapMs ? minGapMs - elapsed : 0;
  lastAutoReplyAt = now + waitMs;
  autoReplyTimestamps.push(lastAutoReplyAt);
  return { allowed: true, waitMs };
}

export function nowStr(tsMs?: number) {
  const d = tsMs && tsMs > 0 ? new Date(tsMs) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return formatDateLocal(now);
  }
  return formatDateLocal(d);
}

function formatDateLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function pushPhoneAuditLog(
  st: PhoneStoreState,
  entry: { entityType: string; entityId: number; action: string; fromValue?: string; toValue?: string; note?: string }
) {
  if (!Array.isArray(st.auditLogs)) st.auditLogs = [];
  st.auditLogs.unshift({
    id: ++st.nextId,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    action: entry.action,
    from_value: String(entry.fromValue ?? ''),
    to_value: String(entry.toValue ?? ''),
    note: String(entry.note ?? ''),
    created_at: nowStr(),
  });
  if (st.auditLogs.length > 400) st.auditLogs = st.auditLogs.slice(0, 400);
}

function nextBagNum(st: PhoneStoreState) {
  return Math.max(0, ...st.customers.map((x) => Number(x.bag_number || 0))) + 1;
}

function getLocalKnownSupplierPhones(st: PhoneStoreState): string[] {
  return [
    ...st.catalog.map((c) => normalizePhoneStrict(c.supplier_phone)).filter(Boolean),
    ...st.customers
      .filter((c) => c.contact_type === 'supplier')
      .map((c) => normalizePhoneStrict(c.phone))
      .filter(Boolean),
  ];
}

function reclassifyLocalContact(
  st: PhoneStoreState,
  c: Customer,
  nextType: ContactType,
  source: 'auto' | 'manual' = 'manual'
) {
  if (source === 'auto' && c.classification_source === 'manual') return;
  c.contact_type = nextType;
  c.classification_source = source;
  if (nextType === 'customer') {
    if (!c.bag_number) c.bag_number = nextBagNum(st);
    if (source === 'manual') c.ai_enabled = 1;
  } else {
    c.ai_enabled = 0;
    const hasOrders = st.items.some((it) => it.customer_id === c.id && it.status !== 'cancelled');
    if (!hasOrders) c.bag_number = null;
  }
  c.updated_at = nowStr();
}

function calcPricing(st: PhoneStoreState, redPrice: number, sourceCurrency = 'SAR', quantity = 1) {
  return calculateSheinPricing({
    redPrice,
    sourceCurrency,
    quantity,
    settings: st.settings,
  });
}

function customerSummary(st: PhoneStoreState, id: number): Customer | null {
  const c = st.customers.find((x) => x.id === id);
  if (!c) return null;
  const items = st.items
    .filter((i) => i.customer_id === id && i.status !== 'cancelled')
    .sort((a, b) => b.id - a.id);
  const payments = st.payments.filter((p) => p.customer_id === id).sort((a, b) => b.id - a.id);
  const totals = computeCustomerTotals(items, payments, st.settings);
  return {
    ...c,
    items,
    payments,
    totals,
  };
}

function fileToCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    if (typeof FileReader === 'undefined') {
      resolve('');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : '';
      if (!src || !file.type.startsWith('image/') || typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve(src);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 720;
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.76));
            return;
          }
        } catch {
          // fallback
        }
        resolve(src);
      };
      img.onerror = () => resolve(src);
      img.src = src;
    };
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

async function readBody(options: RequestInit): Promise<Record<string, any>> {
  if (!options.body) return {};
  if (typeof FormData !== 'undefined' && options.body instanceof FormData) {
    const obj: Record<string, any> = {};
    const entries: Array<[string, FormDataEntryValue]> = [];
    options.body.forEach((v, k) => entries.push([k, v]));
    for (const [k, v] of entries) {
      if (typeof v === 'string') {
        obj[k] = v;
      } else if (typeof File !== 'undefined' && v instanceof File && v.size > 0) {
        obj.media_name = v.name;
        obj.media_mime = v.type || '';
        if (v.name.toLowerCase().endsWith('.txt') || v.type === 'text/plain') {
          obj.file_text = await v.text();
        }
        if (v.size <= 8 * 1024 * 1024 && (v.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(v.name))) {
          const dataUrl = await fileToCompressedDataUrl(v);
          if (dataUrl) {
            // P1-D1: Saves as an actual file on Android Filesystem (not base64 in SQLite!)
            const storedUrl = await saveMediaFileOnDevice(dataUrl, v.name, v.type || 'image/jpeg');
            obj.image_url = storedUrl;
            obj.media_url = storedUrl;
          }
        }
      }
    }
    return obj;
  }
  try {
    return JSON.parse(String(options.body));
  } catch {
    return {};
  }
}

const DELIVERY_STATUS_RANK: Record<string, number> = {
  draft: 0,
  manual_pending: 1,
  failed: 1,
  pending: 2,
  sent: 3,
  delivered: 4,
  read: 5,
};

function stripSecretSettings(settings: SettingsMap): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(settings || {})) {
    if (!PHONE_SECRET_KEYS.has(k)) {
      out[k] = String(v ?? '');
    }
  }
  return out;
}

function computeFinancialTotals(items: OrderItem[], payments: any[]) {
  const active = (items || []).filter((i) => i && i.status !== 'quoted' && i.status !== 'cancelled');
  const totalSellSar = Number(active.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0).toFixed(2));
  const totalSellYer = Math.round(active.reduce((s, i) => s + Number(i.total_sell_yer || 0), 0));
  const totalPaidSar = Number((payments || []).reduce((s, p) => s + Number(p.amount_sar || 0), 0).toFixed(2));
  const totalPaidYer = Math.round((payments || []).reduce((s, p) => s + Number(p.amount_yer || 0), 0));
  return {
    confirmedOrdersCount: active.length,
    totalSellSar,
    totalSellYer,
    totalPaidSar,
    totalPaidYer,
    totalRemainingSar: Math.max(0, Number((totalSellSar - totalPaidSar).toFixed(2))),
    totalRemainingYer: Math.max(0, Math.round(totalSellYer - totalPaidYer)),
  };
}

function buildStateBackupObject(
  st: PhoneStoreState,
  mediaFiles: Array<{ filename: string; mime: string; size: number; base64: string }> = [],
  source: 'android' | 'browser' = 'android'
) {
  const cleanSettings = stripSecretSettings(st.settings);
  const totals = computeFinancialTotals(st.items, st.payments);
  return {
    format: 'my-smart-store-backup',
    version: 2,
    exportedAt: new Date().toISOString(),
    source,
    counts: {
      customers: st.customers.length,
      catalog_items: st.catalog.length,
      batches: st.batches.length,
      order_items: st.items.length,
      payments: st.payments.length,
      messages: st.messages.length,
      mediaFiles: mediaFiles.length,
    },
    totals,
    data: {
      settings: cleanSettings,
      customers: st.customers,
      catalog_items: st.catalog,
      batches: st.batches,
      order_items: st.items,
      payments: st.payments,
      messages: st.messages,
    },
    mediaFiles,
  };
}

function saveAutoBackupInDraft(st: PhoneStoreState, kind: 'daily' | 'pre_restore', dateKey?: string): string {
  const day = dateKey || nowStr().slice(0, 10);
  const id = kind === 'daily' ? `daily-${day}` : `pre-restore-${Date.now()}`;
  const snap = buildStateBackupObject(st, [], isNativeAndroid() ? 'android' : 'browser');
  const existingIdx = st.autoBackups.findIndex((x) => x.id === id);
  const entry = {
    id,
    kind,
    exportedAt: snap.exportedAt,
    counts: snap.counts,
    totals: snap.totals,
    payloadJson: JSON.stringify(snap),
  };
  if (existingIdx >= 0) {
    st.autoBackups[existingIdx] = entry;
  } else {
    st.autoBackups.unshift(entry);
  }
  // Retain latest 7 daily auto-backups & latest 5 pre-restore snapshots
  const dailies = st.autoBackups.filter((x) => x.kind === 'daily').sort((a, b) => b.id.localeCompare(a.id)).slice(0, 7);
  const pres = st.autoBackups
    .filter((x) => x.kind === 'pre_restore')
    .sort((a, b) => b.exportedAt.localeCompare(a.exportedAt))
    .slice(0, 5);
  st.autoBackups = [...dailies, ...pres].sort((a, b) => b.exportedAt.localeCompare(a.exportedAt));
  return id;
}

export async function runDailyAutoBackup(dateKey?: string): Promise<{ id: string }> {
  const id = await mutatePhoneStore((st) => saveAutoBackupInDraft(st, 'daily', dateKey));
  return { id };
}

/**
 * P1-D3, P1-D5, P1-D6:
 * Ingests an incoming native WhatsApp event using strict 2-phase transactions so network calls
 * NEVER hold or clobber concurrent payments, edits, or messages!
 */
export async function ingestIncomingPhoneMessage(incoming: IncomingNativeMessage): Promise<boolean> {
  const evType = incoming.eventType || 'message';

  // 0) Receipt event -> update message status progressively without duplicating
  if (evType === 'receipt' && incoming.targetMsgId && incoming.receiptStatus) {
    return mutatePhoneStore((st) => {
      const target = st.messages.find((m) => m.wa_msg_id === incoming.targetMsgId);
      if (!target) return false;
      const nextSt = incoming.receiptStatus as MessageDeliveryStatus;
      if (nextSt === 'failed') {
        target.status = 'failed';
        return true;
      }
      const curRank = DELIVERY_STATUS_RANK[target.status] ?? 0;
      const nextRank = DELIVERY_STATUS_RANK[nextSt] ?? 0;
      if (nextRank > curRank) {
        target.status = nextSt;
        return true;
      }
      return false;
    });
  }

  // 1) Remote revoke -> preserve in archive!
  if (evType === 'revoke' && incoming.targetMsgId) {
    return mutatePhoneStore((st) => {
      const target = st.messages.find((m) => m.wa_msg_id === incoming.targetMsgId);
      if (target && !target.is_deleted_remote) {
        target.is_deleted_remote = 1;
        target.deleted_at = nowStr();
        return true;
      }
      return false;
    });
  }

  // 2) Remote edit -> preserve original text & history!
  if (evType === 'edit' && incoming.targetMsgId) {
    return mutatePhoneStore((st) => {
      const target = st.messages.find((m) => m.wa_msg_id === incoming.targetMsgId);
      const newText = String(incoming.body || '').trim();
      if (target && newText && target.body !== newText) {
        let history: Array<{ body: string; edited_at: string }> = [];
        try {
          if (target.edit_history_json) history = JSON.parse(target.edit_history_json);
        } catch {
          history = [];
        }
        history.push({ body: target.body, edited_at: nowStr() });
        if (!target.original_body) target.original_body = target.body;
        target.body = newText;
        target.is_edited = 1;
        target.edit_history_json = JSON.stringify(history);
        return true;
      }
      return false;
    });
  }

  const cleanJid = String(incoming.jid || '').trim();
  const cleanPhone = normalizePhoneStrict(incoming.phone) || (!/@lid$/i.test(cleanJid) ? normalizePhoneStrict(cleanJid) : '');
  const text = String(incoming.body || '').trim();
  if (!text && !incoming.mediaUrl) return false;
  if (!cleanPhone && !cleanJid) return false;

  // Phase A Transaction: Deduplicate, match customer ONLY by phone or JID (NEVER by name!), archive incoming message
  const phaseA = await mutatePhoneStore((st) => {
    if (incoming.msgId && st.messages.some((m) => m.wa_msg_id === incoming.msgId)) {
      return { inserted: false as const };
    }

    const knownSup = getLocalKnownSupplierPhones(st);
    const rawName = (incoming.name || '').trim();
    const preClass = classifyContactFromContent({
      text,
      contactName: rawName || cleanPhone,
      phone: cleanPhone,
      mediaType: incoming.mediaType || 'text',
      knownSupplierPhones: knownSup,
    });

    // P1-D6: Match strictly by normalized phone OR exact JID — NEVER merge two customers with the same name!
    let c = st.customers.find(
      (x) => (cleanPhone && x.phone === cleanPhone) || (cleanJid && x.jid === cleanJid)
    );

    if (!c) {
      const cType = preClass.contactType;
      const bag = cType === 'customer' ? nextBagNum(st) : null;
      const defaultLabel =
        cType === 'supplier'
          ? `تاجر ${cleanPhone || ''}`.trim()
          : cType === 'other'
          ? `محادثة ${cleanPhone || ''}`.trim()
          : `زبونة #${bag}`;
      c = {
        id: ++st.nextId,
        // P1-A7 & P1-D6: Store empty string '' when unresolved @lid so LID digits or name never masquerade as phone!
        phone: cleanPhone,
        jid: cleanJid || (cleanPhone ? `${cleanPhone}@s.whatsapp.net` : ''),
        name: rawName || defaultLabel,
        bag_number: bag,
        city: '',
        notes: '',
        ai_enabled: cType === 'customer' ? 1 : 0,
        contact_type: cType,
        classification_source: 'auto',
        unread_count: 0,
        created_at: nowStr(),
        updated_at: nowStr(),
      };
      st.customers.push(c);
    } else {
      if (cleanJid && (!c.jid || (c.jid.endsWith('@lid') && cleanJid.endsWith('@s.whatsapp.net')))) {
        c.jid = cleanJid;
      }
      if (cleanPhone && !c.phone && !st.customers.some((o) => o.id !== c!.id && o.phone === cleanPhone)) {
        c.phone = cleanPhone;
      }
      if (
        rawName &&
        rawName !== cleanPhone &&
        (c.name.startsWith('زبونة #') || c.name.startsWith('تاجر') || c.name.startsWith('محادثة') || c.name === c.phone)
      ) {
        c.name = rawName;
      }
      if (c.classification_source !== 'manual' && preClass.contactType !== 'customer') {
        reclassifyLocalContact(st, c, preClass.contactType, 'auto');
      }
      c.updated_at = nowStr();
    }

    const dir = incoming.direction || 'in';
    const isHist = Boolean(incoming.isHistory || evType === 'history');

    if (!incoming.msgId) {
      const recent = st.messages.filter((m) => m.customer_id === c!.id && m.direction === dir);
      const lastMsg = recent[recent.length - 1];
      if (lastMsg && lastMsg.body === (text || '[صورة منتج]') && lastMsg.media_url === (incoming.mediaUrl || '')) {
        return { inserted: false as const };
      }
    }

    st.messages.push({
      id: ++st.nextId,
      customer_id: c.id,
      direction: dir,
      body: text || '[صورة منتج]',
      media_url: incoming.mediaUrl || '',
      media_type: incoming.mediaType || (incoming.mediaUrl ? 'image' : 'text'),
      media_name: incoming.mediaName || '',
      media_mime: incoming.mediaMime || '',
      wa_msg_id: incoming.msgId || '',
      wa_timestamp: incoming.timestamp || Date.now(),
      is_history: isHist ? 1 : 0,
      ai_analysis_json: '',
      status: dir === 'out' ? 'sent' : 'received',
      is_ai: 0,
      created_at: nowStr(incoming.timestamp),
    });

    if (dir === 'in' && !isHist) {
      c.unread_count = Number(c.unread_count || 0) + 1;
      if (incoming.needsHuman) {
        c.needs_human = 1;
        c.ai_enabled = 0;
      }
    }

    // P1-A8: Owner's own live outgoing message from WhatsApp pauses bot for this chat
    if (dir === 'out') {
      if (!isHist && !incoming.bgReplied) {
        c.ai_enabled = 0;
      }
      return { inserted: true as const, shouldRunBot: false as const };
    }

    if (
      isHist ||
      incoming.bgReplied ||
      (c.contact_type || 'customer') !== 'customer' ||
      st.settings.bot_mode === 'manual' ||
      !c.ai_enabled
    ) {
      return { inserted: true as const, shouldRunBot: false as const };
    }

    const recentMessages = st.messages.filter((m) => m.customer_id === c!.id).slice(-7, -1);
    return {
      inserted: true as const,
      shouldRunBot: true as const,
      customerId: c.id,
      customerSnapshot: { ...c },
      settingsSnapshot: { ...st.settings },
      catalogSnapshot: [...st.catalog],
      recentMessages,
      knownSup,
    };
  });

  if (!phaseA.inserted) return false;
  if (!phaseA.shouldRunBot) return true;

  // Phase B (OUTSIDE transaction mutex!): Optional AI image/text understanding
  let geminiResult: GeminiProductAnalysis | null = null;
  const apiKey = (phaseA.settingsSnapshot.gemini_api_key || '').trim();
  if (apiKey.length > 10) {
    try {
      geminiResult = await analyzeProductWithGeminiClient({
        apiKey,
        model: phaseA.settingsSnapshot.gemini_model || 'gemini-2.5-flash',
        text,
        imageUrl:
          incoming.mediaType === 'image' || (!incoming.mediaType && incoming.mediaUrl)
            ? incoming.mediaUrl || ''
            : '',
        catalogItems: phaseA.catalogSnapshot,
        recentMessages: phaseA.recentMessages,
        customerName: phaseA.customerSnapshot.name,
      });
    } catch {
      geminiResult = null;
    }
  }

  // Phase C Transaction: Compute pricing/reply on latest state & create pending/draft message
  const phaseC = await mutatePhoneStore((st) => {
    const c = st.customers.find((x) => x.id === phaseA.customerId);
    if (!c || (c.contact_type || 'customer') !== 'customer' || !c.ai_enabled || st.settings.bot_mode === 'manual') {
      return null;
    }

    if (geminiResult?.contact_type && c.classification_source !== 'manual') {
      const postClass = classifyContactFromContent({
        text,
        contactName: c.name,
        phone: c.phone,
        mediaType: incoming.mediaType || 'text',
        knownSupplierPhones: getLocalKnownSupplierPhones(st),
        aiSuggestedType: geminiResult.contact_type,
      });
      if (postClass.contactType !== 'customer') {
        reclassifyLocalContact(st, c, postClass.contactType, 'auto');
        return null;
      }
    }

    const rate = Number(st.settings.sar_to_yer_rate || 530);
    let reply = st.settings.bot_greeting;
    let analysisObj: Record<string, any> = {};
    const skuMatch = text.match(/\b(s[a-z]\d{8,14})\b/i);
    const sheinLinkMatch = text.match(/https?:\/\/[^\s]*shein\.[^\s]+/i);

    const lastQuotedAny = [...st.items].reverse().find((i) => i.customer_id === c.id && i.status === 'quoted');
    let pendingOptions: any[] = [];
    const custMsgs = st.messages.filter((m) => m.customer_id === c.id);
    for (let i = custMsgs.length - 1; i >= 0; i--) {
      if (custMsgs[i].direction === 'out' && custMsgs[i].ai_analysis_json) {
        try {
          const parsed = JSON.parse(custMsgs[i].ai_analysis_json);
          if (Array.isArray(parsed?.pending_options) && parsed.pending_options.length > 0) {
            pendingOptions = parsed.pending_options;
          }
        } catch {
          // ignore
        }
        break;
      }
    }

    const nlu = detectCustomerIntent(text, {
      pendingOptions,
      hasQuotedItem: Boolean(lastQuotedAny),
    });

    let intent = nlu.intent;
    if (intent === 'general_chat' && geminiResult?.intent) {
      intent = geminiResult.intent as any;
    }
    if (intent === 'general_chat' && (sheinLinkMatch || skuMatch || incoming.mediaUrl)) {
      intent = 'price_inquiry';
    }

    const detSize = geminiResult?.size || nlu.attrs.size || '';
    const detColor = geminiResult?.color || nlu.attrs.color || '';
    const detQty = Math.max(1, Number(geminiResult?.quantity || nlu.attrs.quantity || 1));

    const combinedSearchQuery = [
      text,
      geminiResult?.product_title,
      geminiResult?.search_keywords_ar,
      geminiResult?.search_keywords_en,
      geminiResult?.sku,
    ]
      .filter(Boolean)
      .join(' ');
    const {
      bestMatch: localCatMatch,
      candidates: catCandidates,
      ambiguous: catalogAmbiguous,
    } = matchCatalogSmart(combinedSearchQuery, st.catalog);

    let selectedFromOptions: CatalogItem | null = null;
    if (intent === 'select_option' && nlu.optionIndex !== null && pendingOptions[nlu.optionIndex]) {
      const optId = Number(pendingOptions[nlu.optionIndex].id);
      selectedFromOptions = st.catalog.find((x) => x.id === optId) || null;
    }

    const cat =
      selectedFromOptions ||
      (geminiResult?.matched_catalog_id
        ? st.catalog.find((x) => x.id === Number(geminiResult!.matched_catalog_id))
        : null) ||
      localCatMatch;

    if (intent === 'needs_human') {
      c.ai_enabled = 0;
      c.needs_human = 1;
      c.updated_at = nowStr();
      pushPhoneAuditLog(st, {
        entityType: 'customer',
        entityId: c.id,
        action: 'human_handoff',
        fromValue: 'ai_enabled=1',
        toValue: 'ai_enabled=0,needs_human=1',
        note: text.slice(0, 140),
      });
      analysisObj = { intent: 'needs_human', human_handoff: true };
      reply = buildHumanHandoffReplyAr(st.settings);
    } else if (intent === 'reject_order') {
      analysisObj = { intent: 'reject_order', negated: true };
      reply = buildRejectionReplyAr(st.settings);
    } else if (intent === 'ambiguous_confirm') {
      analysisObj = { intent: 'ambiguous_confirm', quoted_item_id: lastQuotedAny?.id || null };
      reply = buildAmbiguousConfirmReplyAr(lastQuotedAny, st.settings);
    } else if (intent === 'check_balance') {
      const sum = customerSummary(st, c.id)!;
      analysisObj = { intent: 'check_balance' };
      reply = buildInvoiceTextAr(sum, st.settings);
    } else if (intent === 'order_status') {
      const sum = customerSummary(st, c.id)!;
      analysisObj = { intent: 'order_status' };
      reply = buildOrderStatusReplyAr(sum, st.settings);
    } else if (intent === 'confirm_order') {
      const lastQuoted = [...st.items]
        .reverse()
        .find((i) => i.customer_id === c.id && i.status === 'quoted' && isValidConfirmedPrice(i.unit_sell_sar, i.unit_sell_yer));
      if (lastQuoted) {
        lastQuoted.status = 'confirmed';
        if (detSize) lastQuoted.size = detSize;
        if (detColor) lastQuoted.color = detColor;
        if (detQty > 1) {
          lastQuoted.quantity = detQty;
          lastQuoted.total_sell_sar = Number((lastQuoted.unit_sell_sar * detQty).toFixed(2));
          lastQuoted.total_sell_yer = Math.round(lastQuoted.unit_sell_yer * detQty);
        }
        lastQuoted.exchange_rate_used = lastQuoted.exchange_rate_used || rate;
        let batch = st.batches.find((b) => b.source_type === lastQuoted.source_type && b.status === 'collecting');
        if (!batch) {
          const bNum = st.batches.length + 1;
          batch = {
            id: ++st.nextId,
            name: lastQuoted.source_type === 'shein' ? `دفعة شي إن #${bNum}` : `دفعة التجار #${bNum}`,
            source_type: lastQuoted.source_type,
            supplier_name: lastQuoted.supplier_name,
            status: 'collecting',
            coupon_discount_sar: 0,
            extra_shipping_sar: 0,
            notes: '',
            created_at: nowStr(),
            items: [],
            metrics: {
              pieces: 0,
              sortedPieces: 0,
              totalSellSar: 0,
              totalSellYer: 0,
              totalCostSar: 0,
              netProfitSar: 0,
              netProfitYer: 0,
            },
          };
          st.batches.unshift(batch);
        }
        lastQuoted.batch_id = batch.id;
        pushPhoneAuditLog(st, {
          entityType: 'order_item',
          entityId: lastQuoted.id,
          action: 'status_change',
          fromValue: 'quoted',
          toValue: 'confirmed',
          note: `تأكيد عبر واتساب: ${lastQuoted.title}`,
        });
        const sum = customerSummary(st, c.id)!;
        analysisObj = { intent: 'confirm_order', confirmed_item_id: lastQuoted.id };
        reply = `تم اعتماد وإضافة *${lastQuoted.title}* إلى سلتك في *${st.settings.store_name}* يا ${c.name} ✅🌸\n🧾 إجمالي سلتك الآن (${sum.totals!.confirmed_count} قطع): *${formatDualPrice(sum.totals!.total_sar, sum.totals!.total_yer, st.settings)}*\n🔖 رقم كيسك: *#${c.bag_number}*`;
      } else {
        reply = `وصلني تأكيدك يا ${c.name} 🌸 يرجى التأكد من تسعير القطعة أولاً وسنضيفها لسلتك فوراً (كيس #${c.bag_number}) ✨`;
      }
    } else if (!selectedFromOptions && catalogAmbiguous && catCandidates.length >= 2 && !sheinLinkMatch && !skuMatch) {
      const optionsPayload = catCandidates.map((x) => ({
        id: x.id,
        title: x.title,
        sell_sar: x.sell_sar,
        sell_yer: x.sell_yer,
        supplier_name: x.supplier_name,
      }));
      analysisObj = { intent: 'price_inquiry', ambiguous_catalog: true, pending_options: optionsPayload };
      reply = buildNumberedOptionsReplyAr(catCandidates, st.settings, formatDualPrice);
    } else if (cat) {
      const sellSar = Number(cat.sell_sar || 0);
      const sellYer = Number(cat.sell_yer || Math.round(sellSar * rate));
      if (!isValidConfirmedPrice(sellSar, sellYer)) {
        analysisObj = { intent: 'price_inquiry', needs_red_price: true, matched_catalog_id: cat.id };
        reply = `أهلاً بكِ يا غالية في *${st.settings.store_name}* 🌸\nالمنتج *${cat.title}* متوفر، وسنتأكد من سعره المحدّث اليوم ونرد عليكِ فوراً ✨`;
      } else {
        const qItem: OrderItem = {
          id: ++st.nextId,
          customer_id: c.id,
          batch_id: null,
          source_type: 'supplier',
          supplier_name: cat.supplier_name,
          title: cat.title,
          sku: cat.sku,
          product_url: '',
          image_url: cat.image_url || incoming.mediaUrl || '',
          size: detSize,
          color: detColor,
          quantity: detQty,
          original_price_sar: sellSar,
          red_price_sar: cat.cost_sar,
          commission_sar: Number((sellSar - cat.cost_sar).toFixed(2)),
          shipping_sar: 0,
          unit_cost_sar: cat.cost_sar,
          unit_sell_sar: sellSar,
          unit_sell_yer: sellYer,
          total_sell_sar: Number((sellSar * detQty).toFixed(2)),
          total_sell_yer: Math.round(sellYer * detQty),
          exchange_rate_used: rate,
          status: 'quoted',
          sorted_at: null,
          notes: '',
          created_at: nowStr(),
        };
        st.items.push(qItem);
        analysisObj = {
          intent: 'price_inquiry',
          source_type: 'supplier',
          matched_catalog_id: cat.id,
          product_title: geminiResult?.product_title || cat.title,
          quoted_item_id: qItem.id,
        };
        reply = buildQuoteReplyAr({
          title: cat.title,
          sku: cat.sku,
          size: detSize,
          color: detColor,
          pricing: qItem,
          sourceType: 'supplier',
          supplierName: cat.supplier_name,
          settings: st.settings,
        });
      }
    } else if (sheinLinkMatch || skuMatch || incoming.mediaUrl || geminiResult?.source_type === 'shein') {
      const detSku = geminiResult?.sku || (skuMatch ? skuMatch[1] : '');
      const detUrl = sheinLinkMatch ? sheinLinkMatch[0] : '';
      const detTitle =
        geminiResult?.product_title ||
        geminiResult?.search_keywords_ar ||
        (detSku ? `قطعة شي إن (${detSku})` : text.slice(0, 48) || 'منتج من صورة الزبونة');
      const searchQ = detSku || geminiResult?.search_keywords_en || detTitle || '';
      const sheinSearchUrl = detUrl || buildSheinSearchUrl(searchQ);
      const redPrice = Number(geminiResult?.visible_red_price || 0);
      const cur = geminiResult?.visible_currency === 'USD' ? 'USD' : 'SAR';

      if (redPrice > 0) {
        const p = calcPricing(st, redPrice, cur, detQty);
        const qItem: OrderItem = {
          id: ++st.nextId,
          customer_id: c.id,
          batch_id: null,
          source_type: 'shein',
          supplier_name: 'SHEIN',
          title: detTitle,
          sku: detSku,
          product_url: sheinSearchUrl,
          image_url: incoming.mediaUrl || '',
          size: detSize,
          color: detColor,
          ...p,
          status: 'quoted',
          sorted_at: null,
          notes: 'تسعير تلقائي من الصورة',
          created_at: nowStr(),
        };
        st.items.push(qItem);
        analysisObj = {
          intent: 'price_inquiry',
          source_type: 'shein',
          product_title: detTitle,
          sku: detSku,
          sheinSearchUrl,
          search_keywords_en: geminiResult?.search_keywords_en || '',
          search_keywords_ar: geminiResult?.search_keywords_ar || '',
          visual_description_ar: geminiResult?.visual_description_ar || '',
          quoted_item_id: qItem.id,
          pricing: p,
        };
        reply = buildQuoteReplyAr({
          title: detTitle,
          sku: detSku,
          size: detSize,
          color: detColor,
          pricing: p,
          sourceType: 'shein',
          settings: st.settings,
        });
      } else {
        const qItem: OrderItem = {
          id: ++st.nextId,
          customer_id: c.id,
          batch_id: null,
          source_type: 'shein',
          supplier_name: 'SHEIN',
          title: detTitle,
          sku: detSku,
          product_url: sheinSearchUrl,
          image_url: incoming.mediaUrl || '',
          size: detSize,
          color: detColor,
          quantity: detQty,
          original_price_sar: 0,
          red_price_sar: 0,
          commission_sar: 0,
          shipping_sar: 0,
          unit_cost_sar: 0,
          unit_sell_sar: 0,
          unit_sell_yer: 0,
          total_sell_sar: 0,
          total_sell_yer: 0,
          exchange_rate_used: rate,
          status: 'quoted',
          sorted_at: null,
          notes: 'بانتظار إدخال السعر الأحمر',
          created_at: nowStr(),
        };
        st.items.push(qItem);
        analysisObj = {
          intent: 'price_inquiry',
          source_type: 'shein',
          needs_red_price: true,
          needs_gemini_key: Boolean(incoming.mediaUrl) && !geminiResult,
          product_title: detTitle,
          sku: detSku,
          sheinSearchUrl,
          search_keywords_en: geminiResult?.search_keywords_en || '',
          search_keywords_ar: geminiResult?.search_keywords_ar || '',
          visual_description_ar: geminiResult?.visual_description_ar || '',
          catalogCandidates: catCandidates.map((x: any) => ({
            id: x.id,
            title: x.title,
            sell_sar: x.sell_sar,
            sell_yer: x.sell_yer,
            supplier_name: x.supplier_name,
          })),
          quoted_item_id: qItem.id,
        };
        reply =
          geminiResult?.reply_ar ||
          `وصلني طلبك يا غالية 🌸 جاري التحقق من السعر النهائي للمنتج (${detTitle}) وسأرد عليكِ بالسعر خلال لحظات ✨`;
      }
    } else if (geminiResult?.reply_ar) {
      reply = geminiResult.reply_ar;
    }

    const wantsAuto = st.settings.bot_mode === 'auto' && !analysisObj.needs_red_price;
    const rateSlot = wantsAuto ? acquirePhoneAutoReplySlot() : { allowed: false, waitMs: 0 };
    const shouldAuto = wantsAuto && rateSlot.allowed;

    const outId = ++st.nextId;
    st.messages.push({
      id: outId,
      customer_id: c.id,
      direction: 'out',
      body: reply,
      media_url: '',
      media_type: 'text',
      wa_msg_id: '',
      wa_timestamp: Date.now(),
      ai_analysis_json: JSON.stringify(analysisObj),
      status: shouldAuto ? 'pending' : 'draft',
      is_ai: 1,
      created_at: nowStr(),
    });

    return {
      outId,
      shouldAuto,
      waitMs: rateSlot.waitMs,
      phone: c.phone,
      jid: c.jid,
      contactName: c.name,
      reply,
    };
  });

  // Phase D (OUTSIDE transaction mutex!): Send over native WhatsApp if auto-reply is active, then finalize status atomically
  if (phaseC && phaseC.shouldAuto) {
    if (phaseC.waitMs > 0) {
      await new Promise((r) => setTimeout(r, phaseC.waitMs));
    }
    const del = await sendPhoneWhatsApp({
      phone: phaseC.phone,
      jid: phaseC.jid,
      contactName: phaseC.contactName,
      text: phaseC.reply,
    });
    await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === phaseC.outId);
      if (!m) return;
      m.wa_msg_id = del.msgId || '';
      if (del.delivered) {
        if (m.status === 'pending') m.status = 'sent';
        m.send_error = '';
      } else {
        m.status = 'failed';
        m.send_error = del.error || 'فشل الإرسال لعدم اتصال واتساب';
      }
    });
  }

  return true;
}

export async function handleDemoRequest(url: string, options: RequestInit = {}): Promise<any> {
  const method = (options.method || 'GET').toUpperCase();
  const [pathname, qs] = url.split('?');
  const params = new URLSearchParams(qs || '');
  const body = await readBody(options);
  const onAndroid = isNativeAndroid();

  const botModeSnapshot = await readPhoneStore((st) => st.settings.bot_mode);

  // Route real WhatsApp control endpoints directly to the embedded native phone engine on Android APK!
  if (onAndroid) {
    if (pathname === '/api/whatsapp/status') {
      return await fetchNativeWhatsAppStatus(botModeSnapshot);
    }
    if (pathname === '/api/whatsapp/reconnect' && method === 'POST') {
      return await requestNativeReconnect(botModeSnapshot);
    }
    if (pathname === '/api/whatsapp/pairing-code' && method === 'POST') {
      return await requestNativePairingCode(
        String(body.phone || ''),
        botModeSnapshot,
        Boolean(body.replaceSession)
      );
    }
    if (pathname === '/api/whatsapp/connect' && method === 'POST') {
      if (body.phone) {
        return await requestNativePairingCode(
          String(body.phone),
          botModeSnapshot,
          Boolean(body.replaceSession)
        );
      }
      return await requestNativeQrConnect(botModeSnapshot, Boolean(body.replaceSession));
    }
    if (pathname === '/api/whatsapp/disconnect' && method === 'POST') {
      return await disconnectNativeWhatsApp(Boolean(body.clearAuth), botModeSnapshot);
    }
  }

  if (pathname === '/api/dashboard') {
    const waStatus: WhatsAppStatus = onAndroid
      ? await fetchNativeWhatsAppStatus(botModeSnapshot)
      : {
          provider: 'baileys',
          status: 'disconnected',
          hasSession: false,
          qrDataUrl: '',
          pairingCode: '',
          phoneInfo: null,
          lastError: '',
          botMode: botModeSnapshot,
        };

    return readPhoneStore((st) => {
      const rate = Number(st.settings.sar_to_yer_rate || 530);
      const financials = computeDashboardFinancials(st.items, st.payments, st.batches, st.settings);
      const active = st.items.filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
      const drafts = st.messages
        .filter((m) => m.status === 'draft')
        .sort((a, b) => b.id - a.id)
        .map((m) => {
          const c = st.customers.find((x) => x.id === m.customer_id);
          return { ...m, customer_name: c?.name, customer_phone: c?.phone, bag_number: c?.bag_number };
        });

      const out: DashboardData = {
        whatsapp: waStatus,
        settings: {
          store_name: st.settings.store_name,
          sar_to_yer_rate: rate,
          bot_mode: st.settings.bot_mode,
          default_display_currency: st.settings.default_display_currency || 'BOTH',
          include_shipping_in_profit: st.settings.include_shipping_in_profit || '0',
          has_gemini_key: Boolean(st.settings.gemini_api_key),
        },
        stats: {
          customersCount: st.customers.filter((c) => (c.contact_type || 'customer') === 'customer').length,
          suppliersCount: st.customers.filter((c) => c.contact_type === 'supplier').length,
          needsHumanCount: st.customers.filter((c) => Boolean(c.needs_human)).length,
          totalPieces: financials.totalPieces,
          pendingDrafts: drafts.length,
          quotedItems: st.items.filter((i) => i.status === 'quoted').length,
          awaitingSort: financials.pendingSortCount,
          sortedItems: active
            .filter((i) => i.status === 'sorted' || i.status === 'delivered')
            .reduce((s, i) => s + Number(i.quantity || 1), 0),
          catalogCount: st.catalog.length,
          batchesCount: st.batches.length,
          totalRevenueSar: financials.totalRevenueSar,
          totalRevenueYer: financials.totalRevenueYer,
          totalCostSar: financials.totalCostSar,
          totalShippingSar: financials.totalShippingCollectedSar,
          totalShippingCollectedSar: financials.totalShippingCollectedSar,
          totalShippingCollectedYer: financials.totalShippingCollectedYer,
          includeShippingInProfit: financials.includeShippingInProfit,
          totalProfitSar: financials.totalProfitSar,
          totalProfitYer: financials.totalProfitYer,
          totalPaidSar: financials.totalPaidSar,
          totalPaidYer: financials.totalPaidYer,
          totalRemainingSar: financials.totalRemainingSar,
          totalRemainingYer: financials.totalRemainingYer,
        },
        recentDrafts: drafts.slice(0, 10),
      };
      return out;
    });
  }

  if (
    pathname === '/api/whatsapp/status' ||
    pathname === '/api/whatsapp/connect' ||
    pathname === '/api/whatsapp/reconnect' ||
    pathname === '/api/whatsapp/pairing-code' ||
    pathname === '/api/whatsapp/disconnect'
  ) {
    return readPhoneStore((st) => ({
      provider: st.settings.whatsapp_provider,
      status: 'disconnected',
      hasSession: false,
      qrDataUrl: '',
      pairingCode: '',
      phoneInfo: null,
      lastError:
        method === 'POST' && (pathname === '/api/whatsapp/connect' || pathname === '/api/whatsapp/pairing-code')
          ? 'لإصدار كود الربط الفعلي، استخدم تطبيق الأندرويد المثبت على هاتفك أو نسخة الكمبيوتر.'
          : '',
      botMode: st.settings.bot_mode,
    }));
  }

  if (pathname === '/api/settings') {
    if (method === 'PUT') {
      const saved = await mutatePhoneStore((st) => {
        st.settings = { ...st.settings, ...body };
        return {
          settings: { ...st.settings },
          mutedJids: st.customers.filter((c) => !c.ai_enabled || (c.contact_type && c.contact_type !== 'customer')).map((c) => c.jid || c.phone).filter(Boolean),
          supplierPhones: getLocalKnownSupplierPhones(st),
        };
      });
      if (onAndroid) {
        syncNativeAutoReplyConfig({
          botMode: saved.settings.bot_mode,
          storeName: saved.settings.store_name,
          greeting: saved.settings.bot_greeting,
          mutedJids: saved.mutedJids,
          supplierPhones: saved.supplierPhones,
        }).catch(() => {});
      }
      return saved.settings;
    }
    return readPhoneStore((st) => ({ ...st.settings }));
  }

  if (pathname === '/api/demo/clear' || pathname === '/api/store/reset') {
    await mutatePhoneStore((st) => {
      const preservedSettings = { ...st.settings };
      const preservedAutoBackups = [...st.autoBackups];
      const preservedMeta = { ...st.meta };
      const fresh = createEmptyPhoneState();
      Object.assign(st, fresh);
      st.settings = preservedSettings;
      st.autoBackups = preservedAutoBackups;
      st.meta = preservedMeta;
    });
    return { ok: true };
  }

  if (pathname === '/api/backup/auto-list') {
    return readPhoneStore((st) => ({
      ok: true,
      backups: listAutoBackupsFromState(st),
      lastExternalExportAt: st.meta.last_external_export_at || '',
    }));
  }

  if (pathname === '/api/backup/export') {
    const snapshot = await readPhoneStore((st) => ({
      stateCopy: JSON.parse(JSON.stringify(st)) as PhoneStoreState,
      mediaUrls: Array.from(
        new Set([
          ...st.messages.map((m) => m.media_url).filter(Boolean),
          ...st.items.map((i) => i.image_url).filter(Boolean),
          ...st.catalog.map((c) => c.image_url).filter(Boolean),
        ])
      ),
    }));

    const mediaFiles: Array<{ filename: string; mime: string; size: number; base64: string }> = [];
    const seenFilenames = new Set<string>();

    for (const u of snapshot.mediaUrls) {
      if (/\/wa\/media\//.test(u) && onAndroid) {
        const fetched = await fetchNativeMediaAsBase64(u);
        if (fetched && !seenFilenames.has(fetched.filename)) {
          seenFilenames.add(fetched.filename);
          mediaFiles.push(fetched);
        }
      } else if (u.includes('/media/') || u.startsWith('data:')) {
        const devMedia = await readDeviceMediaFileAsBase64(u);
        if (devMedia && !seenFilenames.has(devMedia.filename)) {
          seenFilenames.add(devMedia.filename);
          mediaFiles.push(devMedia);
        }
      }
    }

    await mutatePhoneStore((st) => {
      st.meta.last_external_export_at = new Date().toISOString();
    }).catch(() => {});

    return buildStateBackupObject(snapshot.stateCopy, mediaFiles, onAndroid ? 'android' : 'browser');
  }

  if (pathname === '/api/backup/restore' && method === 'POST') {
    let payload: any = body?.backup || body;
    if (typeof payload === 'string') payload = JSON.parse(payload);
    const raw = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
    if (!raw || typeof raw !== 'object' || (!Array.isArray(raw.customers) && !Array.isArray(raw.messages))) {
      throw new Error('ملف النسخة الاحتياطية غير صالح أو تالف');
    }

    const inCustomers: any[] = Array.isArray(raw.customers) ? raw.customers : [];
    const inCatalog: any[] = Array.isArray(raw.catalog_items)
      ? raw.catalog_items
      : Array.isArray(raw.catalog)
      ? raw.catalog
      : [];
    const inBatches: any[] = Array.isArray(raw.batches) ? raw.batches : [];
    const inItems: any[] = Array.isArray(raw.order_items)
      ? raw.order_items
      : Array.isArray(raw.items)
      ? raw.items
      : [];
    const inPayments: any[] = Array.isArray(raw.payments) ? raw.payments : [];
    const inMessages: any[] = Array.isArray(raw.messages) ? raw.messages : [];
    const inMediaFiles: any[] = Array.isArray(payload?.mediaFiles) ? payload.mediaFiles : [];
    const totals = computeFinancialTotals(inItems, inPayments);

    if (body?.previewOnly) {
      return {
        ok: true,
        preview: true,
        format: payload?.format || 'my-smart-store-backup',
        version: Number(payload?.version || 2),
        exportedAt: payload?.exportedAt || '',
        source: payload?.source || 'unknown',
        counts: {
          customers: inCustomers.length,
          catalog_items: inCatalog.length,
          batches: inBatches.length,
          order_items: inItems.length,
          payments: inPayments.length,
          messages: inMessages.length,
          mediaFiles: inMediaFiles.length,
          hasSettings: Boolean(raw.settings),
        },
        totals,
      };
    }

    const restoredUrlMap = new Map<string, string>();
    let mediaRestored = 0;

    for (const mf of inMediaFiles) {
      const fname = String(mf?.filename || '').split('/').pop()?.trim() || '';
      const b64 = String(mf?.base64 || '').trim();
      if (!fname || !b64) continue;
      if (onAndroid) {
        const newUrl = await restoreNativeMediaFile(fname, b64);
        if (newUrl) {
          restoredUrlMap.set(fname, newUrl);
          mediaRestored++;
          continue;
        }
      }
      const savedDeviceUrl = await saveMediaFileOnDevice(b64, fname, mf.mime || 'image/jpeg').catch(() => '');
      if (savedDeviceUrl) {
        restoredUrlMap.set(fname, savedDeviceUrl);
        mediaRestored++;
      }
    }

    const extractName = (u: string) => {
      const clean = String(u || '').split('?')[0];
      if (clean.startsWith('/uploads/')) return clean.slice('/uploads/'.length).split('/').pop() || '';
      const m = clean.match(/\/(?:wa\/)?media\/([^/]+)$/);
      return m ? m[1] : '';
    };
    const remapMedia = (u: unknown) => {
      const urlStr = String(u || '').trim();
      if (!urlStr || urlStr.startsWith('data:')) return urlStr;
      const fn = extractName(urlStr);
      if (fn && restoredUrlMap.has(fn)) return restoredUrlMap.get(fn)!;
      return urlStr;
    };

    const mode = body?.mode === 'merge' ? 'merge' : 'replace';
    const restoreSettings = body?.restoreSettings !== false;

    return mutatePhoneStore((st) => {
      // P1-F2: Always take an automatic pre-restore snapshot before modifying state!
      const preRestoreSnapshotId = saveAutoBackupInDraft(st, 'pre_restore');

      const stats = {
        customers: 0,
        catalog_items: 0,
        batches: 0,
        order_items: 0,
        payments: 0,
        messages: 0,
        mediaRestored,
      };

      if (restoreSettings && raw.settings && typeof raw.settings === 'object') {
        const safeSettings: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw.settings)) {
          if (!PHONE_SECRET_KEYS.has(k) && v !== undefined && v !== null) {
            safeSettings[k] = String(v);
          }
        }
        st.settings = { ...createDefaultSettings(), ...st.settings, ...safeSettings };
      }

      if (mode === 'replace') {
        const usedPhones = new Set<string>();
        st.customers = inCustomers.map((c) => {
          stats.customers++;
          const ct: ContactType = ['customer', 'supplier', 'other'].includes(c.contact_type)
            ? c.contact_type
            : 'customer';
          let cleanP = normalizePhoneStrict(c.phone);
          if (cleanP && usedPhones.has(cleanP)) cleanP = '';
          if (cleanP) usedPhones.add(cleanP);
          return {
            ...c,
            id: Number(c.id),
            phone: cleanP,
            jid: c.jid || (cleanP ? `${cleanP}@s.whatsapp.net` : ''),
            bag_number:
              c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0
                ? Number(c.bag_number)
                : null,
            contact_type: ct,
            classification_source: c.classification_source === 'manual' ? 'manual' : 'auto',
            ai_enabled: c.ai_enabled !== undefined ? Number(c.ai_enabled) : ct === 'customer' ? 1 : 0,
          };
        });
        st.catalog = inCatalog.map((ci) => {
          stats.catalog_items++;
          return { ...ci, id: Number(ci.id), image_url: remapMedia(ci.image_url) };
        });
        st.batches = inBatches.map((b) => {
          stats.batches++;
          return { ...b, id: Number(b.id) };
        });
        st.items = inItems.map((oi) => {
          stats.order_items++;
          return {
            ...oi,
            id: Number(oi.id),
            customer_id: Number(oi.customer_id),
            image_url: remapMedia(oi.image_url),
          };
        });
        st.payments = inPayments.map((p) => {
          stats.payments++;
          return { ...p, id: Number(p.id), customer_id: Number(p.customer_id) };
        });
        st.messages = inMessages.map((m) => {
          stats.messages++;
          return {
            ...m,
            id: Number(m.id),
            customer_id: Number(m.customer_id),
            media_url: remapMedia(m.media_url),
          };
        });
      } else {
        const custIdMap = new Map<number, number>();
        for (const c of inCustomers) {
          const phone = normalizePhoneStrict(c.phone);
          const cleanJid = String(c.jid || '').trim();
          const existing = st.customers.find(
            (x) => (phone && x.phone === phone) || (cleanJid && x.jid === cleanJid)
          );
          const ct: ContactType = ['customer', 'supplier', 'other'].includes(c.contact_type)
            ? c.contact_type
            : 'customer';
          if (existing) {
            custIdMap.set(Number(c.id), existing.id);
            if (c.classification_source === 'manual' && existing.classification_source !== 'manual') {
              reclassifyLocalContact(st, existing, ct, 'manual');
            }
            continue;
          }
          const newId = ++st.nextId;
          let bagNum =
            c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0
              ? Number(c.bag_number)
              : null;
          if (bagNum !== null && st.customers.some((x) => x.bag_number === bagNum)) {
            bagNum = nextBagNum(st);
          }
          if (ct === 'customer' && !bagNum) bagNum = nextBagNum(st);
          st.customers.push({
            id: newId,
            phone,
            jid: cleanJid || (phone ? `${phone}@s.whatsapp.net` : ''),
            name: String(c.name || `جهة #${bagNum || newId}`),
            bag_number: bagNum,
            city: String(c.city || ''),
            notes: String(c.notes || ''),
            ai_enabled: c.ai_enabled !== undefined ? Number(c.ai_enabled) : ct === 'customer' ? 1 : 0,
            contact_type: ct,
            classification_source: c.classification_source === 'manual' ? 'manual' : 'auto',
            created_at: c.created_at || nowStr(),
            updated_at: c.updated_at || nowStr(),
          });
          custIdMap.set(Number(c.id), newId);
          stats.customers++;
        }

        for (const ci of inCatalog) {
          if (
            st.catalog.some(
              (x) => x.title === ci.title && x.supplier_name === ci.supplier_name && x.sku === (ci.sku || '')
            )
          ) {
            continue;
          }
          st.catalog.push({ ...ci, id: ++st.nextId, image_url: remapMedia(ci.image_url) });
          stats.catalog_items++;
        }

        const batchIdMap = new Map<number, number>();
        for (const b of inBatches) {
          const ex = st.batches.find((x) => x.name === b.name && x.created_at === b.created_at);
          if (ex) {
            batchIdMap.set(Number(b.id), ex.id);
            continue;
          }
          const nid = ++st.nextId;
          st.batches.push({ ...b, id: nid, items: [] });
          batchIdMap.set(Number(b.id), nid);
          stats.batches++;
        }

        for (const oi of inItems) {
          const cid = custIdMap.get(Number(oi.customer_id));
          if (!cid) continue;
          if (st.items.some((x) => x.customer_id === cid && x.title === oi.title && x.created_at === oi.created_at)) {
            continue;
          }
          st.items.push({
            ...oi,
            id: ++st.nextId,
            customer_id: cid,
            batch_id: oi.batch_id ? batchIdMap.get(Number(oi.batch_id)) ?? null : null,
            image_url: remapMedia(oi.image_url),
          });
          stats.order_items++;
        }

        for (const p of inPayments) {
          const cid = custIdMap.get(Number(p.customer_id));
          if (!cid) continue;
          if (
            st.payments.some(
              (x) => x.customer_id === cid && x.amount_sar === p.amount_sar && x.created_at === p.created_at
            )
          ) {
            continue;
          }
          st.payments.push({ ...p, id: ++st.nextId, customer_id: cid });
          stats.payments++;
        }

        for (const m of inMessages) {
          const cid = custIdMap.get(Number(m.customer_id));
          if (!cid) continue;
          if (m.wa_msg_id && st.messages.some((x) => x.customer_id === cid && x.wa_msg_id === m.wa_msg_id)) continue;
          if (
            !m.wa_msg_id &&
            st.messages.some(
              (x) =>
                x.customer_id === cid &&
                x.direction === m.direction &&
                x.body === m.body &&
                x.created_at === m.created_at
            )
          ) {
            continue;
          }
          st.messages.push({ ...m, id: ++st.nextId, customer_id: cid, media_url: remapMedia(m.media_url) });
          stats.messages++;
        }
      }

      const allIds = [
        ...st.customers.map((x) => Number(x.id || 0)),
        ...st.catalog.map((x) => Number(x.id || 0)),
        ...st.batches.map((x) => Number(x.id || 0)),
        ...st.items.map((x) => Number(x.id || 0)),
        ...st.payments.map((x) => Number(x.id || 0)),
        ...st.messages.map((x) => Number(x.id || 0)),
      ];
      st.nextId = Math.max(st.nextId, 1, ...allIds) + 1;
      return { ok: true, mode, stats, preRestoreSnapshotId };
    });
  }

  if (pathname === '/api/ai/analyze-image' && method === 'POST') {
    const ctx = await readPhoneStore((st) => {
      const msgId = body.messageId ? Number(body.messageId) : null;
      const msg = msgId ? st.messages.find((m) => m.id === msgId) : null;
      const customer = msg ? st.customers.find((c) => c.id === msg.customer_id) : undefined;
      return {
        msg,
        customer,
        settings: { ...st.settings },
        catalog: [...st.catalog],
      };
    });

    const effectiveText = String(body.text || ctx.msg?.body || '').trim();
    const effectiveImg = body.imageBase64
      ? `data:${body.imageMime || 'image/jpeg'};base64,${String(body.imageBase64).replace(/^data:[^;]+;base64,/, '')}`
      : String(body.image_url || body.media_url || ctx.msg?.media_url || '');

    let geminiResult: GeminiProductAnalysis | null = null;
    let usedGemini = false;
    const apiKey = (ctx.settings.gemini_api_key || '').trim();
    if (apiKey.length > 10) {
      try {
        geminiResult = await analyzeProductWithGeminiClient({
          apiKey,
          model: ctx.settings.gemini_model || 'gemini-2.5-flash',
          text: effectiveText,
          imageUrl: effectiveImg,
          catalogItems: ctx.catalog,
          customerName: ctx.customer?.name || '',
        });
        usedGemini = Boolean(geminiResult);
      } catch {
        geminiResult = null;
      }
    }

    return readPhoneStore((st) => {
      const skuM = effectiveText.match(/\b(s[a-z]\d{8,14})\b/i);
      const linkM = effectiveText.match(/https?:\/\/[^\s]*shein\.[^\s]+/i);
      const sku = geminiResult?.sku || (skuM ? skuM[1] : '');
      const title = geminiResult?.product_title || geminiResult?.search_keywords_ar || '';
      const searchQuery =
        sku || geminiResult?.search_keywords_en || title || effectiveText.replace(/\[.*?\]/g, '').trim();
      const sheinSearchUrl = (linkM ? linkM[0] : '') || buildSheinSearchUrl(searchQuery);

      const combined = [
        effectiveText,
        title,
        geminiResult?.search_keywords_ar,
        geminiResult?.search_keywords_en,
        sku,
      ]
        .filter(Boolean)
        .join(' ');
      const { bestMatch, candidates } = matchCatalogSmart(combined, st.catalog);
      const matchedCatalog =
        (geminiResult?.matched_catalog_id
          ? st.catalog.find((x) => x.id === Number(geminiResult!.matched_catalog_id))
          : null) || bestMatch;

      const redPrice = Number(geminiResult?.visible_red_price || 0);
      const cur = geminiResult?.visible_currency === 'USD' ? 'USD' : 'SAR';
      const qty = Math.max(1, Number(geminiResult?.quantity || 1));
      const pricing = redPrice > 0 ? calcPricing(st, redPrice, cur, qty) : null;

      const suggestedReply = pricing
        ? `أهلاً بكِ يا غالية 🌸\n🛍️ ${title || `منتج شي إن ${sku}`.trim()}\n❤️ السعر الأحمر بالموقع: ${pricing.red_price_sar} ر.س\n💰 السعر النهائي شامل العمولة والشحن: *${pricing.unit_sell_sar} ر.س (${pricing.unit_sell_yer.toLocaleString('en-US')} ر.ي)*\n\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* مع المقاس واللون ✨`
        : geminiResult?.reply_ar || '';

      return {
        ok: true,
        usedGemini,
        needsGeminiKey: !usedGemini,
        productTitle: title,
        sku,
        size: geminiResult?.size || '',
        color: geminiResult?.color || '',
        quantity: qty,
        visibleRedPrice: redPrice,
        visibleOriginalPrice: Number(geminiResult?.visible_original_price || 0),
        currency: cur,
        searchKeywordsEn: geminiResult?.search_keywords_en || '',
        searchKeywordsAr: geminiResult?.search_keywords_ar || '',
        visualDescriptionAr: geminiResult?.visual_description_ar || '',
        sheinSearchUrl,
        matchedCatalog,
        catalogCandidates: candidates,
        pricing,
        suggestedReply,
      };
    });
  }

  if (pathname === '/api/shein/lookup') {
    return readPhoneStore((st) => {
      const red = Number(body.manualRedPrice || 0);
      const pricing =
        red > 0 ? calcPricing(st, red, body.sourceCurrency || 'SAR', Number(body.quantity || 1)) : null;
      const sheinSearchUrl = body.url || buildSheinSearchUrl(body.sku || body.query || '');
      const suggestedReply = pricing
        ? `أهلاً بكِ يا غالية 🌸\n❤️ السعر الأحمر بالموقع: ${pricing.red_price_sar} ر.س\n💰 السعر النهائي شامل العمولة والشحن: *${pricing.unit_sell_sar} ر.س (${pricing.unit_sell_yer.toLocaleString('en-US')} ر.ي)*\n\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* مع المقاس واللون ✨`
        : '';
      return {
        info: {
          ok: red > 0,
          url: body.url || '',
          searchUrl: sheinSearchUrl,
          sku: body.sku || '',
          title: body.query || (body.sku ? `منتج شي إن (${body.sku})` : 'منتج شي إن'),
          redPrice: red,
          error:
            red <= 0
              ? 'أدخلي السعر الأحمر الظاهر في الموقع (أو استخدمي قراءة صورة المنتج) لحساب السعر النهائي فوراً.'
              : undefined,
        },
        pricing,
        suggestedReply,
      };
    });
  }

  if (pathname === '/api/archive/stats') {
    return readPhoneStore((st): ArchiveStats => {
      const activeMsgs = st.messages.filter((m) => m.status !== 'rejected');
      const typeCounts = { all: st.customers.length, customer: 0, supplier: 0, other: 0 };
      for (const c of st.customers) {
        const ct = c.contact_type || 'customer';
        if (ct === 'supplier') typeCounts.supplier++;
        else if (ct === 'other') typeCounts.other++;
        else typeCounts.customer++;
      }
      return {
        chatsCount: st.customers.length,
        typeCounts,
        totalMessages: activeMsgs.length,
        mediaCount: activeMsgs.filter((m) => Boolean(m.media_url) || (m.media_type && m.media_type !== 'text')).length,
        deletedPreservedCount: activeMsgs.filter((m) => Boolean(m.is_deleted_remote)).length,
        editedCount: activeMsgs.filter((m) => Boolean(m.is_edited)).length,
        historyCount: activeMsgs.filter((m) => Boolean(m.is_history)).length,
      };
    });
  }

  if (pathname === '/api/chats') {
    return readPhoneStore((st) => {
      const q = (params.get('q') || '').trim().toLowerCase();
      const filter = (params.get('filter') || 'all').trim();
      const typeFilter = (params.get('type') || 'all').trim();
      const enriched = st.customers
        .map((c) => {
          const msgs = st.messages
            .filter((m) => m.customer_id === c.id && m.status !== 'rejected')
            .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
          const last = msgs[msgs.length - 1];
          return {
            ...c,
            contact_type: c.contact_type || 'customer',
            classification_source: c.classification_source || 'auto',
            last_message: last?.body || '',
            last_message_at: last?.created_at || c.updated_at,
            draft_count: msgs.filter((m) => m.status === 'draft').length,
            deleted_count: msgs.filter((m) => Boolean(m.is_deleted_remote)).length,
            media_count: msgs.filter((m) => Boolean(m.media_url) || (m.media_type && m.media_type !== 'text')).length,
            total_messages: msgs.length,
            _msgs: msgs,
          };
        })
        .filter((c) => {
          if (['customer', 'supplier', 'other'].includes(typeFilter) && (c.contact_type || 'customer') !== typeFilter) {
            return false;
          }
          if (filter === 'drafts' && !c.draft_count) return false;
          if (filter === 'deleted' && !c.deleted_count) return false;
          if (filter === 'media' && !c.media_count) return false;
          if (q) {
            const hitMeta =
              c.name.toLowerCase().includes(q) ||
              (c.phone || '').toLowerCase().includes(q) ||
              String(c.bag_number || '').includes(q);
            const hitMsg = c._msgs.some(
              (m) =>
                m.body.toLowerCase().includes(q) ||
                (m.original_body || '').toLowerCase().includes(q) ||
                (m.media_name || '').toLowerCase().includes(q)
            );
            if (!hitMeta && !hitMsg) return false;
          }
          return true;
        })
        .sort((a, b) => (b.last_message_at || '').localeCompare(a.last_message_at || ''));

      return enriched.map(({ _msgs, ...rest }) => rest);
    });
  }

  const chatMsgsMatch = pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
  if (chatMsgsMatch) {
    const cid = Number(chatMsgsMatch[1]);
    const q = (params.get('q') || '').trim().toLowerCase();
    // Reset unread count when opening conversation
    await mutatePhoneStore((st) => {
      const c = st.customers.find((x) => x.id === cid);
      if (c && c.unread_count) c.unread_count = 0;
    }).catch(() => {});
    return readPhoneStore((st) => {
      const msgs = st.messages
        .filter((m) => {
          if (m.customer_id !== cid) return false;
          if (!q) return true;
          return (
            m.body.toLowerCase().includes(q) ||
            (m.original_body || '').toLowerCase().includes(q) ||
            (m.media_name || '').toLowerCase().includes(q)
          );
        })
        .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);
      return {
        customer: customerSummary(st, cid),
        messages: msgs,
      };
    });
  }

  if (pathname === '/api/chats/import' && method === 'POST') {
    const rawText = String(body.file_text || body.rawText || '');
    if (!rawText.trim()) throw new Error('الملف أو نص المحادثة فارغ');
    const ownerName = String(body.ownerName || '').trim();
    const parsed = parseWhatsAppExportText(rawText, ownerName);

    if (body.previewOnly === 'true' || body.previewOnly === true) {
      return {
        ok: true,
        preview: true,
        senders: parsed.senders,
        totalCount: parsed.messages.length,
        sample: parsed.messages.slice(0, 5),
      };
    }

    return mutatePhoneStore((st) => {
      const contactNameInput = String(body.name || '').trim();
      const phoneInput = normalizePhoneStrict(body.phone || '');
      const inferredContactSender = parsed.senders.find(
        (s) => !ownerName || !s.name.toLowerCase().includes(ownerName.toLowerCase())
      )?.name;
      const finalName = contactNameInput || inferredContactSender || 'محادثة مستوردة';
      const importJid = phoneInput ? `${phoneInput}@s.whatsapp.net` : `import_${Date.now()}@import.local`;

      const explicitType = ['customer', 'supplier', 'other'].includes(body.contact_type)
        ? (body.contact_type as ContactType)
        : null;
      const sampleText = parsed.messages
        .filter((m) => m.direction === 'in')
        .slice(0, 25)
        .map((m) => m.body)
        .join('\n');
      const inferredType =
        explicitType ||
        classifyContactFromContent({
          text: sampleText,
          contactName: finalName,
          phone: phoneInput,
          knownSupplierPhones: getLocalKnownSupplierPhones(st),
        }).contactType;

      let c = phoneInput ? st.customers.find((x) => x.phone === phoneInput) : undefined;
      if (!c) {
        const bag = inferredType === 'customer' ? nextBagNum(st) : null;
        c = {
          id: ++st.nextId,
          phone: phoneInput,
          jid: importJid,
          name: finalName,
          bag_number: bag,
          city: '',
          notes: '',
          ai_enabled: inferredType === 'customer' ? 1 : 0,
          contact_type: inferredType,
          classification_source: explicitType ? 'manual' : 'auto',
          created_at: nowStr(),
          updated_at: nowStr(),
        };
        st.customers.push(c);
      } else if (explicitType || c.classification_source !== 'manual') {
        reclassifyLocalContact(st, c, inferredType, explicitType ? 'manual' : 'auto');
      }

      let importedCount = 0;
      let skippedCount = 0;
      for (const m of parsed.messages) {
        const dup = st.messages.some(
          (ex) =>
            ex.customer_id === c!.id &&
            ex.direction === m.direction &&
            ex.body === m.body &&
            ex.created_at === m.createdAt
        );
        if (dup) {
          skippedCount++;
          continue;
        }
        st.messages.push({
          id: ++st.nextId,
          customer_id: c.id,
          direction: m.direction,
          body: m.body,
          media_url: '',
          media_type: m.mediaType,
          media_name: m.mediaName,
          is_history: 1,
          ai_analysis_json: '',
          status: m.direction === 'out' ? 'sent' : 'received',
          is_ai: 0,
          created_at: m.createdAt,
        });
        importedCount++;
      }
      c.updated_at = nowStr();
      return { ok: true, importedCount, skippedCount, senders: parsed.senders, customer: c };
    });
  }

  // P1-E1..E3: Honest send status on /api/chats/:id/send without holding transaction across network!
  const chatSendMatch = pathname.match(/^\/api\/chats\/(\d+)\/send$/);
  if (chatSendMatch && method === 'POST') {
    const cid = Number(chatSendMatch[1]);
    const text = String(body.body || '').trim();
    if (!text) throw new Error('الرسالة فارغة');
    const manualLaunch = Boolean(body.manualLaunch);

    const prep = await mutatePhoneStore((st) => {
      const cust = st.customers.find((x) => x.id === cid);
      if (!cust) throw new Error('جهة الاتصال غير موجودة');
      const msg: ChatMessage = {
        id: ++st.nextId,
        customer_id: cid,
        direction: 'out',
        body: text,
        media_url: '',
        media_type: 'text',
        wa_msg_id: '',
        wa_timestamp: Date.now(),
        ai_analysis_json: '',
        status: manualLaunch ? 'manual_pending' : 'pending',
        is_ai: 0,
        created_at: nowStr(),
      };
      st.messages.push(msg);
      return { msgId: msg.id, cust: { ...cust }, msgSnapshot: { ...msg } };
    });

    if (manualLaunch) {
      return {
        ok: true,
        message: prep.msgSnapshot,
        delivery: { delivered: false, channel: 'manual_pending' },
      };
    }

    const delivery = onAndroid
      ? await sendPhoneWhatsApp({
          phone: prep.cust.phone,
          jid: prep.cust.jid,
          contactName: prep.cust.name,
          text,
        })
      : { delivered: false, channel: 'offline', error: 'واتساب غير متصل — يمكنك الإرسال يدوياً أو ربط واتساب' };

    const finalMsg = await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === prep.msgId);
      if (!m) return prep.msgSnapshot;
      if (delivery.msgId) m.wa_msg_id = delivery.msgId;
      if (delivery.delivered) {
        if (m.status === 'pending') m.status = 'sent';
        m.send_error = '';
      } else {
        m.status = 'failed';
        m.send_error = delivery.error || 'فشل الإرسال لعدم اتصال واتساب';
      }
      return { ...m };
    });

    return { ok: true, message: finalMsg, delivery };
  }

  if (pathname === '/api/whatsapp/simulate' && method === 'POST') {
    const text = String(body.body || '');
    const mime = String(body.media_mime || '');
    const mType = !(body.media_url || body.image_url)
      ? 'text'
      : mime.startsWith('audio/')
      ? 'audio'
      : mime.startsWith('video/')
      ? 'video'
      : mime && !mime.startsWith('image/')
      ? 'document'
      : 'image';
    const explicitType = ['customer', 'supplier', 'other'].includes(body.contact_type)
      ? (body.contact_type as ContactType)
      : null;

    return mutatePhoneStore((st) => {
      const cleanPhone = normalizePhoneStrict(body.phone || '');
      const preClass = classifyContactFromContent({
        text,
        contactName: body.name || '',
        phone: cleanPhone,
        mediaType: mType,
        knownSupplierPhones: getLocalKnownSupplierPhones(st),
      });

      let c = cleanPhone ? st.customers.find((x) => x.phone === cleanPhone) : undefined;
      if (!c) {
        const cType = explicitType || preClass.contactType;
        const bag = cType === 'customer' ? nextBagNum(st) : null;
        const genPhone = cleanPhone || `96777000${String(bag || st.nextId).padStart(4, '0')}`;
        c = {
          id: ++st.nextId,
          phone: genPhone,
          jid: `${genPhone}@s.whatsapp.net`,
          name:
            body.name ||
            (cType === 'supplier' ? `تاجر #${st.nextId}` : cType === 'other' ? `محادثة #${st.nextId}` : `زبونة #${bag}`),
          bag_number: bag,
          city: '',
          notes: '',
          ai_enabled: cType === 'customer' ? 1 : 0,
          contact_type: cType,
          classification_source: explicitType ? 'manual' : 'auto',
          created_at: nowStr(),
          updated_at: nowStr(),
        };
        st.customers.push(c);
      } else if (explicitType) {
        reclassifyLocalContact(st, c, explicitType, 'manual');
      } else if (c.classification_source !== 'manual' && preClass.contactType !== 'customer') {
        reclassifyLocalContact(st, c, preClass.contactType, 'auto');
      }

      st.messages.push({
        id: ++st.nextId,
        customer_id: c.id,
        direction: 'in',
        body: text || '[صورة منتج]',
        media_url: body.media_url || body.image_url || '',
        media_type: mType,
        media_name: body.media_name || '',
        media_mime: mime,
        ai_analysis_json: '',
        status: 'received',
        is_ai: 0,
        created_at: nowStr(),
      });

      if ((c.contact_type || 'customer') !== 'customer') {
        return {
          ok: true,
          customer: c,
          outcome: { handled: false, reason: `classified_${c.contact_type}` },
        };
      }

      let reply = st.settings.bot_greeting;
      const { bestMatch: cat } = matchCatalogSmart(text, st.catalog);
      if (/(كم حساب|فاتور|الباقي|المتبقي)/.test(text)) {
        const sum = customerSummary(st, c.id)!;
        reply = `🧾 حسابك يا ${c.name} (كيس #${c.bag_number}):\nالإجمالي: ${sum.totals!.total_sar} ر.س (${sum.totals!.total_yer.toLocaleString('en-US')} ر.ي)\nالمدفوع: ${sum.totals!.paid_sar} ر.س\nالمتبقي: *${sum.totals!.remaining_sar} ر.س (${sum.totals!.remaining_yer.toLocaleString('en-US')} ر.ي)* 🌸`;
      } else if (/(وين طلب|متى توصل|حالة)/.test(text)) {
        reply = `أهلاً ${c.name} 🌸 طلباتك مسجلة في الكيس رقم #${c.bag_number} وجاري متابعتها وتحديث حالتها أولاً بأول ✨`;
      } else if (cat && cat.sell_sar > 0) {
        reply = `أهلاً بكِ يا غالية 🌸\n🛍️ ${cat.title} (${cat.supplier_name})\n💰 السعر: *${cat.sell_sar} ر.س (${cat.sell_yer.toLocaleString('en-US')} ر.ي)*\nردي بـ «اعتمدي» لإضافته لسلتك فوراً ✨`;
      } else if (/(اعتمد|أضيف|ضيفي)/.test(text)) {
        reply = `تم تأكيد الإضافة لسلتك يا ${c.name} ✅🌸 (كيس #${c.bag_number})`;
      }

      const outMsg: ChatMessage = {
        id: ++st.nextId,
        customer_id: c.id,
        direction: 'out',
        body: reply,
        media_url: '',
        media_type: 'text',
        ai_analysis_json: '{}',
        status: 'draft',
        is_ai: 1,
        created_at: nowStr(),
      };
      st.messages.push(outMsg);
      return { ok: true, customer: c, outcome: { handled: true, message: outMsg } };
    });
  }

  // P1-E1..E3: Honest draft approval + retry endpoint
  const msgApprove = pathname.match(/^\/api\/messages\/(\d+)\/approve$/);
  if (msgApprove && method === 'POST') {
    const targetId = Number(msgApprove[1]);
    const manualLaunch = Boolean(body.manualLaunch);

    const prep = await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === targetId);
      if (!m) throw new Error('المسودة غير موجودة');
      if (body.body !== undefined) m.body = String(body.body);
      m.status = manualLaunch ? 'manual_pending' : 'pending';
      m.send_error = '';
      const cust = st.customers.find((x) => x.id === m.customer_id);
      return { msg: { ...m }, cust: cust ? { ...cust } : null };
    });

    if (manualLaunch) {
      return {
        ok: true,
        message: prep.msg,
        delivery: { delivered: false, channel: 'manual_pending' },
      };
    }

    const delivery =
      onAndroid && prep.cust
        ? await sendPhoneWhatsApp({
            phone: prep.cust.phone,
            jid: prep.cust.jid,
            contactName: prep.cust.name,
            text: prep.msg.body,
          })
        : { delivered: false, channel: 'offline', error: 'واتساب غير متصل حالياً' };

    const updated = await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === targetId);
      if (!m) return prep.msg;
      if (delivery.msgId) m.wa_msg_id = delivery.msgId;
      if (delivery.delivered) {
        if (m.status === 'pending') m.status = 'sent';
        m.send_error = '';
      } else {
        m.status = 'failed';
        m.send_error = delivery.error || 'فشل الإرسال لعدم اتصال واتساب';
      }
      return { ...m };
    });

    return { ok: true, message: updated, delivery };
  }

  const msgRetry = pathname.match(/^\/api\/messages\/(\d+)\/retry$/);
  if (msgRetry && method === 'POST') {
    const targetId = Number(msgRetry[1]);
    const prep = await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === targetId);
      if (!m) throw new Error('الرسالة غير موجودة');
      m.status = 'pending';
      m.send_error = '';
      const cust = st.customers.find((x) => x.id === m.customer_id);
      return { msg: { ...m }, cust: cust ? { ...cust } : null };
    });

    const delivery =
      onAndroid && prep.cust
        ? await sendPhoneWhatsApp({
            phone: prep.cust.phone,
            jid: prep.cust.jid,
            contactName: prep.cust.name,
            text: prep.msg.body,
          })
        : { delivered: false, channel: 'offline', error: 'واتساب غير متصل حالياً' };

    const updated = await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === targetId);
      if (!m) return prep.msg;
      if (delivery.msgId) m.wa_msg_id = delivery.msgId;
      if (delivery.delivered) {
        if (m.status === 'pending') m.status = 'sent';
        m.send_error = '';
      } else {
        m.status = 'failed';
        m.send_error = delivery.error || 'فشل الإرسال لعدم اتصال واتساب';
      }
      return { ...m };
    });

    return { ok: true, message: updated, delivery };
  }

  const msgReject = pathname.match(/^\/api\/messages\/(\d+)\/reject$/);
  if (msgReject && method === 'POST') {
    const targetId = Number(msgReject[1]);
    await mutatePhoneStore((st) => {
      const m = st.messages.find((x) => x.id === targetId);
      if (m) m.status = 'rejected';
    });
    return { ok: true };
  }

  if (pathname === '/api/customers') {
    if (method === 'POST') {
      return mutatePhoneStore((st) => {
        const cleanName = String(body.name || '').trim();
        const cleanPhone = normalizePhoneStrict(body.phone);
        if (!cleanName || !cleanPhone || cleanPhone.length < 7) {
          throw new Error('يرجى إدخال اسم الزبونة ورقم واتساب صحيح');
        }
        const duplicate = st.customers.find((x) => x.phone === cleanPhone);
        if (duplicate) {
          const err: any = new Error(`رقم الواتساب (${cleanPhone}) مسجّل مسبقاً باسم «${duplicate.name}»`);
          err.statusCode = 409;
          err.existingCustomer = duplicate;
          throw err;
        }
        const cType: ContactType = ['customer', 'supplier', 'other'].includes(body.contact_type)
          ? body.contact_type
          : 'customer';
        const bag = cType === 'customer' ? nextBagNum(st) : null;
        const c: Customer = {
          id: ++st.nextId,
          phone: cleanPhone,
          jid: `${cleanPhone}@s.whatsapp.net`,
          name: cleanName,
          bag_number: bag,
          city: String(body.city || '').trim(),
          notes: String(body.notes || '').trim(),
          ai_enabled: cType === 'customer' ? 1 : 0,
          contact_type: cType,
          classification_source: 'manual',
          created_at: nowStr(),
          updated_at: nowStr(),
        };
        st.customers.push(c);
        return customerSummary(st, c.id);
      });
    }
    return readPhoneStore((st) => {
      const typeFilter = (params.get('type') || 'customer').trim();
      return st.customers
        .filter((c) => {
          if (typeFilter === 'all') return true;
          return (c.contact_type || 'customer') === typeFilter;
        })
        .map((c) => customerSummary(st, c.id));
    });
  }

  const custMatch = pathname.match(/^\/api\/customers\/(\d+)$/);
  if (custMatch) {
    const cid = Number(custMatch[1]);
    if (method === 'DELETE') {
      await mutatePhoneStore((st) => {
        st.customers = st.customers.filter((x) => x.id !== cid);
        st.items = st.items.filter((x) => x.customer_id !== cid);
        st.payments = st.payments.filter((x) => x.customer_id !== cid);
        st.messages = st.messages.filter((x) => x.customer_id !== cid);
      });
      return { ok: true };
    }
    if (method === 'PATCH') {
      return mutatePhoneStore((st) => {
        const c = st.customers.find((x) => x.id === cid);
        if (!c) throw new Error('جهة الاتصال غير موجودة');
        if (body.ai_enabled !== undefined) c.ai_enabled = body.ai_enabled ? 1 : 0;
        if (body.needs_human !== undefined) c.needs_human = body.needs_human ? 1 : 0;
        if (body.name) c.name = String(body.name).trim();
        if (body.phone !== undefined) {
          const nextP = normalizePhoneStrict(body.phone);
          if (nextP && st.customers.some((o) => o.id !== cid && o.phone === nextP)) {
            throw new Error(`رقم الواتساب (${nextP}) مسجّل لجهة اتصال أخرى`);
          }
          if (nextP) {
            c.phone = nextP;
            if (!c.jid || c.jid.endsWith('@s.whatsapp.net')) c.jid = `${nextP}@s.whatsapp.net`;
          }
        }
        if (body.city !== undefined) c.city = String(body.city);
        if (body.notes !== undefined) c.notes = String(body.notes);
        if (body.contact_type && ['customer', 'supplier', 'other'].includes(body.contact_type)) {
          reclassifyLocalContact(st, c, body.contact_type, 'manual');
        }
        c.updated_at = nowStr();
        return customerSummary(st, cid);
      });
    }
  }

  const custPay = pathname.match(/^\/api\/customers\/(\d+)\/payments$/);
  if (custPay && method === 'POST') {
    const cid = Number(custPay[1]);
    return mutatePhoneStore((st) => {
      const rate = Number(body.exchange_rate_used || st.settings.sar_to_yer_rate || 530);
      const amt = Number(body.amount || 0);
      if (amt <= 0) throw new Error('يرجى إدخال مبلغ صحيح أكبر من صفر');
      const curr = body.currency === 'YER' ? 'YER' : 'SAR';
      const norm = normalizePaymentAmounts({ amount: amt, currency: curr, rate });
      const pid = ++st.nextId;
      st.payments.push({
        id: pid,
        customer_id: cid,
        amount_sar: norm.amount_sar,
        amount_yer: norm.amount_yer,
        currency: norm.currency,
        original_amount: norm.original_amount,
        exchange_rate_used: norm.exchange_rate_used,
        method: body.method || 'كريمي',
        note: body.note || '',
        created_at: nowStr(),
      });
      pushPhoneAuditLog(st, {
        entityType: 'payment',
        entityId: pid,
        action: 'created',
        fromValue: '',
        toValue: `${norm.original_amount} ${norm.currency} @ ${norm.exchange_rate_used}`,
        note: body.method || 'كريمي',
      });
      return customerSummary(st, cid);
    });
  }

  const payIdMatch = pathname.match(/^\/api\/payments\/(\d+)$/);
  if (payIdMatch) {
    const pid = Number(payIdMatch[1]);
    if (method === 'DELETE') {
      await mutatePhoneStore((st) => {
        const old = st.payments.find((p) => p.id === pid);
        st.payments = st.payments.filter((p) => p.id !== pid);
        if (old) {
          pushPhoneAuditLog(st, {
            entityType: 'payment',
            entityId: pid,
            action: 'deleted',
            fromValue: `${old.original_amount || old.amount_sar} ${old.currency}`,
            toValue: '',
            note: 'حذف دفعة مالية',
          });
        }
      });
      return { ok: true };
    }
    if (method === 'PATCH') {
      return mutatePhoneStore((st) => {
        const p = st.payments.find((x) => x.id === pid);
        if (!p) throw new Error('الدفعة المالية غير موجودة');
        const rate = Number(body.exchange_rate_used || p.exchange_rate_used || st.settings.sar_to_yer_rate || 530);
        const curr = body.currency ? (body.currency === 'YER' ? 'YER' : 'SAR') : p.currency;
        const amt =
          body.amount !== undefined
            ? Number(body.amount)
            : curr === 'YER'
            ? Number(p.original_amount || p.amount_yer)
            : Number(p.original_amount || p.amount_sar);
        if (!Number.isFinite(amt) || amt <= 0) throw new Error('يرجى إدخال مبلغ صحيح أكبر من صفر');
        const prevDesc = `${p.original_amount || p.amount_sar} ${p.currency}`;
        const norm = normalizePaymentAmounts({ amount: amt, currency: curr, rate });
        p.currency = norm.currency;
        p.original_amount = norm.original_amount;
        p.exchange_rate_used = norm.exchange_rate_used;
        p.amount_sar = norm.amount_sar;
        p.amount_yer = norm.amount_yer;
        if (body.method !== undefined) p.method = String(body.method);
        if (body.note !== undefined) p.note = String(body.note);
        pushPhoneAuditLog(st, {
          entityType: 'payment',
          entityId: pid,
          action: 'updated',
          fromValue: prevDesc,
          toValue: `${norm.original_amount} ${norm.currency} @ ${norm.exchange_rate_used}`,
          note: p.method,
        });
        return customerSummary(st, p.customer_id);
      });
    }
  }

  const custInvoice = pathname.match(/^\/api\/customers\/(\d+)\/send-invoice$/);
  if (custInvoice && method === 'POST') {
    const cid = Number(custInvoice[1]);
    const prep = await readPhoneStore((st) => {
      const sum = customerSummary(st, cid);
      if (!sum) throw new Error('الزبونة غير موجودة');
      const txt = buildInvoiceTextAr(sum, st.settings);
      return { sum, txt };
    });
    const imgUrl = body.imageBase64
      ? await saveMediaFileOnDevice(String(body.imageBase64), `invoice_${cid}.png`, 'image/png')
      : '';
    const delivery = onAndroid
      ? await sendPhoneWhatsApp({
          phone: prep.sum.phone,
          jid: prep.sum.jid,
          contactName: prep.sum.name,
          text: prep.txt,
          imageBase64: body.imageBase64 || '',
          imageMime: body.imageMime || 'image/png',
        })
      : { delivered: false, channel: 'offline' };

    await mutatePhoneStore((st) => {
      st.messages.push({
        id: ++st.nextId,
        customer_id: cid,
        direction: 'out',
        body: prep.txt,
        media_url: imgUrl,
        media_type: imgUrl ? 'image' : 'text',
        wa_msg_id: (delivery as any)?.waMsgId || '',
        wa_timestamp: Date.now(),
        ai_analysis_json: '',
        status: delivery.delivered ? 'sent' : 'manual_pending',
        is_ai: 0,
        created_at: nowStr(),
      });
    });

    return { ok: true, invoiceText: prep.txt, mediaUrl: imgUrl, sentAsImage: Boolean(body.imageBase64), delivery };
  }

  if (pathname === '/api/order-items') {
    if (method === 'POST') {
      return mutatePhoneStore((st) => {
        const rate = Number(st.settings.sar_to_yer_rate || 530);
        const qty = Math.max(1, Number(body.quantity || 1));
        const isShein = body.source_type !== 'supplier';
        const status = (body.status || 'confirmed') as OrderItem['status'];
        const p = isShein
          ? calcPricing(st, Number(body.red_price_sar || 0), body.source_currency || 'SAR', qty)
          : {
              original_price_sar: Number(body.unit_sell_sar || 0),
              red_price_sar: Number(body.red_price_sar || 0),
              commission_sar: Number((Number(body.unit_sell_sar || 0) - Number(body.red_price_sar || 0)).toFixed(2)),
              shipping_sar: 0,
              unit_cost_sar: Number(body.red_price_sar || 0),
              unit_sell_sar: Number(body.unit_sell_sar || 0),
              unit_sell_yer: Math.round(Number(body.unit_sell_sar || 0) * rate),
              total_sell_sar: Number((Number(body.unit_sell_sar || 0) * qty).toFixed(2)),
              total_sell_yer: Math.round(Number(body.unit_sell_sar || 0) * qty * rate),
            };

        // P3-A1: quoted items NEVER enter a purchase batch before confirmation!
        let batchId: number | null = null;
        if (status !== 'quoted') {
          let batch = st.batches.find(
            (b) => b.source_type === (isShein ? 'shein' : 'supplier') && b.status === 'collecting'
          );
          if (!batch) {
            const bNum = st.batches.length + 1;
            batch = {
              id: ++st.nextId,
              name: isShein ? `دفعة شي إن #${bNum}` : `دفعة التجار المحليين #${bNum}`,
              source_type: isShein ? 'shein' : 'supplier',
              supplier_name: isShein ? 'SHEIN' : body.supplier_name || 'تاجر محلي',
              status: 'collecting',
              coupon_discount_sar: 0,
              extra_shipping_sar: 0,
              notes: '',
              created_at: nowStr(),
              items: [],
              metrics: {
                pieces: 0,
                sortedPieces: 0,
                totalSellSar: 0,
                totalSellYer: 0,
                totalCostSar: 0,
                netProfitSar: 0,
                netProfitYer: 0,
              },
            };
            st.batches.unshift(batch);
          }
          batchId = batch.id;
        }

        const item: OrderItem = {
          id: ++st.nextId,
          customer_id: Number(body.customer_id),
          batch_id: batchId,
          source_type: isShein ? 'shein' : 'supplier',
          supplier_name: body.supplier_name || (isShein ? 'SHEIN' : 'تاجر محلي'),
          title: body.title || 'منتج جديد',
          sku: body.sku || '',
          product_url: body.product_url || '',
          image_url: body.image_url || '',
          size: body.size || '',
          color: body.color || '',
          quantity: qty,
          ...p,
          exchange_rate_used: rate,
          status,
          sorted_at: null,
          notes: body.notes || '',
          created_at: nowStr(),
        };
        st.items.push(item);
        pushPhoneAuditLog(st, {
          entityType: 'order_item',
          entityId: item.id,
          action: 'created',
          fromValue: '',
          toValue: status,
          note: `${item.title} ×${qty}`,
        });
        return { ok: true, item };
      });
    }
    return readPhoneStore((st) => {
      const statusFilter = params.get('status');
      return [...st.items]
        .sort((a, b) => b.id - a.id)
        .filter((i) => (!statusFilter ? true : i.status === statusFilter))
        .map((i) => {
          const c = st.customers.find((x) => x.id === i.customer_id);
          return { ...i, customer_name: c?.name, customer_phone: c?.phone, bag_number: c?.bag_number };
        });
    });
  }

  const itemMatch = pathname.match(/^\/api\/order-items\/(\d+)$/);
  if (itemMatch) {
    const id = Number(itemMatch[1]);
    if (method === 'DELETE') {
      await mutatePhoneStore((st) => {
        const old = st.items.find((x) => x.id === id);
        st.items = st.items.filter((x) => x.id !== id);
        if (old) {
          pushPhoneAuditLog(st, {
            entityType: 'order_item',
            entityId: id,
            action: 'deleted',
            fromValue: old.status,
            toValue: '',
            note: old.title,
          });
        }
      });
      return { ok: true };
    }
    if (method === 'PATCH') {
      return mutatePhoneStore((st) => {
        const rate = Number(st.settings.sar_to_yer_rate || 530);
        const it = st.items.find((x) => x.id === id);
        if (!it) throw new Error('القطعة غير موجودة');
        const prevStatus = it.status;
        const prevSell = it.unit_sell_sar;
        const prevQty = it.quantity;
        if (body.title !== undefined) it.title = String(body.title);
        if (body.sku !== undefined) it.sku = String(body.sku);
        if (body.size !== undefined) it.size = String(body.size);
        if (body.color !== undefined) it.color = String(body.color);
        if (body.notes !== undefined) it.notes = String(body.notes);
        if (body.quantity !== undefined) it.quantity = Math.max(1, Number(body.quantity || 1));

        if (body.catalog_item_id) {
          const cat = st.catalog.find((x) => x.id === Number(body.catalog_item_id));
          if (cat) {
            const cSellSar = Number(cat.sell_sar || 0);
            const cSellYer = Number(cat.sell_yer || Math.round(cSellSar * rate));
            const cCostSar = Number(cat.cost_sar || 0);
            it.source_type = 'supplier';
            it.supplier_name = cat.supplier_name;
            it.title = cat.title;
            it.sku = cat.sku || it.sku;
            it.red_price_sar = cCostSar;
            it.unit_cost_sar = cCostSar;
            it.shipping_sar = 0;
            it.unit_sell_sar = cSellSar;
            it.unit_sell_yer = cSellYer;
            it.commission_sar = Number((cSellSar - cCostSar).toFixed(2));
            it.total_sell_sar = Number((cSellSar * it.quantity).toFixed(2));
            it.total_sell_yer = Math.round(cSellYer * it.quantity);
            it.exchange_rate_used = rate;
          }
        } else if (body.red_price_sar !== undefined && it.source_type === 'shein') {
          const p = calcPricing(st, Number(body.red_price_sar), 'SAR', it.quantity);
          Object.assign(it, p);
        } else if (body.unit_sell_sar !== undefined) {
          if (body.unit_cost_sar !== undefined) {
            it.unit_cost_sar = Number(body.unit_cost_sar);
            it.red_price_sar = it.unit_cost_sar;
          }
          const lockedRate = it.status !== 'quoted' && it.exchange_rate_used ? Number(it.exchange_rate_used) : rate;
          it.unit_sell_sar = Number(body.unit_sell_sar);
          it.unit_sell_yer = Math.round(it.unit_sell_sar * lockedRate);
          it.commission_sar = Number((it.unit_sell_sar - it.unit_cost_sar - it.shipping_sar).toFixed(2));
          it.total_sell_sar = Number((it.unit_sell_sar * it.quantity).toFixed(2));
          it.total_sell_yer = Math.round(it.unit_sell_yer * it.quantity);
          it.exchange_rate_used = lockedRate;
        } else if (body.quantity !== undefined) {
          it.total_sell_sar = Number((it.unit_sell_sar * it.quantity).toFixed(2));
          it.total_sell_yer = Math.round(it.unit_sell_yer * it.quantity);
        }
        if (body.status) it.status = body.status;
        if (it.status === 'quoted') {
          it.batch_id = null;
        } else if (prevStatus === 'quoted' && it.status !== 'cancelled' && !it.batch_id) {
          let batch = st.batches.find((b) => b.source_type === it.source_type && b.status === 'collecting');
          if (!batch) {
            const bNum = st.batches.length + 1;
            batch = {
              id: ++st.nextId,
              name: it.source_type === 'shein' ? `دفعة شي إن #${bNum}` : `دفعة التجار #${bNum}`,
              source_type: it.source_type,
              supplier_name: it.supplier_name,
              status: 'collecting',
              coupon_discount_sar: 0,
              extra_shipping_sar: 0,
              notes: '',
              created_at: nowStr(),
              items: [],
              metrics: {
                pieces: 0,
                sortedPieces: 0,
                totalSellSar: 0,
                totalSellYer: 0,
                totalCostSar: 0,
                netProfitSar: 0,
                netProfitYer: 0,
              },
            };
            st.batches.unshift(batch);
          }
          it.batch_id = batch.id;
        }
        if (it.status === 'sorted' && !it.sorted_at) it.sorted_at = nowStr();
        if (it.status !== prevStatus) {
          pushPhoneAuditLog(st, {
            entityType: 'order_item',
            entityId: it.id,
            action: 'status_change',
            fromValue: prevStatus,
            toValue: it.status,
            note: it.title,
          });
        } else if (it.unit_sell_sar !== prevSell || it.quantity !== prevQty) {
          pushPhoneAuditLog(st, {
            entityType: 'order_item',
            entityId: it.id,
            action: 'price_or_qty_change',
            fromValue: `${prevSell}×${prevQty}`,
            toValue: `${it.unit_sell_sar}×${it.quantity}`,
            note: it.title,
          });
        }
        return { ...it };
      });
    }
  }

  if (pathname === '/api/catalog') {
    if (method === 'POST') {
      return mutatePhoneStore((st) => {
        const rate = Number(st.settings.sar_to_yer_rate || 530);
        const costSar = Number(body.cost_sar || 0);
        const sellSar = Number(body.sell_sar || 0);
        const item: CatalogItem = {
          id: ++st.nextId,
          title: body.title || 'منتج جديد',
          category: body.category || 'أدوات منزلية',
          supplier_name: body.supplier_name || 'تاجر محلي',
          supplier_phone: normalizePhoneStrict(body.supplier_phone) || String(body.supplier_phone || ''),
          sku: body.sku || `PRD-${st.nextId}`,
          cost_sar: costSar,
          sell_sar: sellSar,
          cost_yer: Math.round(costSar * rate),
          sell_yer: Math.round(sellSar * rate),
          // P2-12: Save uploaded catalog photo URL on mobile too!
          image_url: body.image_url || body.media_url || '',
          keywords: body.keywords || '',
          in_stock: 1,
        };
        st.catalog.unshift(item);
        return item;
      });
    }
    return readPhoneStore((st) => [...st.catalog]);
  }

  const catMatch = pathname.match(/^\/api\/catalog\/(\d+)$/);
  if (catMatch) {
    const cid = Number(catMatch[1]);
    if (method === 'DELETE') {
      await mutatePhoneStore((st) => {
        st.catalog = st.catalog.filter((x) => x.id !== cid);
      });
      return { ok: true };
    }
    if (method === 'PATCH') {
      return mutatePhoneStore((st) => {
        const rate = Number(st.settings.sar_to_yer_rate || 530);
        const ci = st.catalog.find((x) => x.id === cid);
        if (!ci) throw new Error('منتج الكتالوج غير موجود');
        if (body.title !== undefined) ci.title = String(body.title);
        if (body.category !== undefined) ci.category = String(body.category);
        if (body.supplier_name !== undefined) ci.supplier_name = String(body.supplier_name);
        if (body.supplier_phone !== undefined) ci.supplier_phone = String(body.supplier_phone);
        if (body.sku !== undefined) ci.sku = String(body.sku);
        if (body.keywords !== undefined) ci.keywords = String(body.keywords);
        if (body.image_url || body.media_url) ci.image_url = body.image_url || body.media_url;
        if (body.cost_sar !== undefined) {
          ci.cost_sar = Number(body.cost_sar || 0);
          ci.cost_yer = Math.round(ci.cost_sar * rate);
        }
        if (body.sell_sar !== undefined) {
          ci.sell_sar = Number(body.sell_sar || 0);
          ci.sell_yer = Math.round(ci.sell_sar * rate);
        }
        return { ...ci };
      });
    }
  }

  if (pathname === '/api/batches') {
    if (method === 'POST') {
      return mutatePhoneStore((st) => {
        const b: Batch = {
          id: ++st.nextId,
          name: body.name || 'دفعة جديدة',
          source_type: body.source_type || 'shein',
          supplier_name: body.supplier_name || 'SHEIN',
          status: 'collecting',
          coupon_discount_sar: 0,
          extra_shipping_sar: 0,
          notes: body.notes || '',
          created_at: nowStr(),
          items: [],
          metrics: {
            pieces: 0,
            sortedPieces: 0,
            totalSellSar: 0,
            totalSellYer: 0,
            totalCostSar: 0,
            netProfitSar: 0,
            netProfitYer: 0,
          },
        };
        st.batches.unshift(b);
        pushPhoneAuditLog(st, {
          entityType: 'batch',
          entityId: b.id,
          action: 'created',
          fromValue: '',
          toValue: b.status,
          note: b.name,
        });
        return b;
      });
    }
    return readPhoneStore((st) => {
      return st.batches.map((b) => {
        const items = st.items
          .filter((i) => i.batch_id === b.id && i.status !== 'quoted' && i.status !== 'cancelled')
          .map((i) => {
            const c = st.customers.find((x) => x.id === i.customer_id);
            return { ...i, customer_name: c?.name, customer_phone: c?.phone, bag_number: c?.bag_number };
          });
        return {
          ...b,
          items,
          metrics: computeBatchMetrics(b, items, st.settings),
        };
      });
    });
  }

  const batchPatch = pathname.match(/^\/api\/batches\/(\d+)$/);
  if (batchPatch) {
    const bid = Number(batchPatch[1]);
    if (method === 'DELETE') {
      await mutatePhoneStore((st) => {
        const old = st.batches.find((b) => b.id === bid);
        st.items.forEach((i) => {
          if (i.batch_id === bid) i.batch_id = null;
        });
        st.batches = st.batches.filter((b) => b.id !== bid);
        if (old) {
          pushPhoneAuditLog(st, {
            entityType: 'batch',
            entityId: bid,
            action: 'deleted',
            fromValue: old.status,
            toValue: '',
            note: old.name,
          });
        }
      });
      return { ok: true };
    }
    if (method === 'PATCH') {
      return mutatePhoneStore((st) => {
        const b = st.batches.find((x) => x.id === bid);
        if (!b) throw new Error('الدفعة غير موجودة');
        const prevStatus = b.status;
        if (body.name !== undefined && String(body.name).trim()) b.name = String(body.name).trim();
        if (body.status) b.status = body.status;
        if (body.coupon_discount_sar !== undefined) b.coupon_discount_sar = Number(body.coupon_discount_sar);
        if (body.extra_shipping_sar !== undefined) b.extra_shipping_sar = Number(body.extra_shipping_sar);
        if (body.notes !== undefined) b.notes = String(body.notes);
        if (b.status !== prevStatus) {
          pushPhoneAuditLog(st, {
            entityType: 'batch',
            entityId: b.id,
            action: 'status_change',
            fromValue: prevStatus,
            toValue: b.status,
            note: b.name,
          });
        }
        if (body.propagateStatus && body.status) {
          if (body.status === 'completed') {
            st.items
              .filter((i) => i.batch_id === b.id && !['quoted', 'cancelled'].includes(i.status))
              .forEach((i) => {
                i.status = 'delivered';
              });
          } else {
            st.items
              .filter((i) => i.batch_id === b.id && !['quoted', 'sorted', 'delivered', 'cancelled'].includes(i.status))
              .forEach((i) => {
                i.status = body.status;
              });
          }
        }
        return { ...b };
      });
    }
  }

  if (pathname === '/api/audit-logs') {
    return readPhoneStore((st) => {
      const entityType = params.get('entity_type') || '';
      const entityId = Number(params.get('entity_id') || 0);
      const limit = Math.max(1, Math.min(500, Number(params.get('limit') || 100)));
      return (st.auditLogs || [])
        .filter((a) => (!entityType || a.entity_type === entityType) && (!entityId || a.entity_id === entityId))
        .slice(0, limit);
    });
  }

  if (pathname === '/api/reports') {
    return readPhoneStore((st) =>
      buildFinancialReports({
        customers: st.customers,
        batches: st.batches,
        items: st.items,
        payments: st.payments,
        settings: st.settings,
      })
    );
  }

  if (pathname === '/api/sorter/lookup') {
    return readPhoneStore((st) => {
      const q = (params.get('q') || '').toLowerCase();
      const matches = st.items
        .filter((i) => {
          if (i.status === 'quoted' || i.status === 'cancelled') return false;
          const c = st.customers.find((x) => x.id === i.customer_id);
          return (
            i.sku.toLowerCase().includes(q) ||
            i.title.toLowerCase().includes(q) ||
            (c?.name || '').toLowerCase().includes(q)
          );
        })
        .map((i) => {
          const sum = customerSummary(st, i.customer_id);
          return {
            ...i,
            customer_name: sum?.name,
            customer_phone: sum?.phone,
            bag_number: sum?.bag_number,
            customer_city: sum?.city,
            customer_totals: sum?.totals,
          };
        });
      return { query: q, matches };
    });
  }

  const sortMark = pathname.match(/^\/api\/sorter\/mark-sorted\/(\d+)$/);
  if (sortMark && method === 'POST') {
    const itemId = Number(sortMark[1]);
    const prep = await mutatePhoneStore((st) => {
      const it = st.items.find((x) => x.id === itemId);
      if (!it) throw new Error('القطعة غير موجودة');
      it.status = 'sorted';
      it.sorted_at = nowStr();
      const cust = st.customers.find((x) => x.id === it.customer_id);
      return { it: { ...it }, cust: cust ? { ...cust } : null };
    });

    let delivery: any = { delivered: false, channel: 'offline' };
    if (onAndroid && body.notifyCustomer !== false && prep.cust) {
      const msg = `🎉 بشرى سارة يا ${prep.cust.name} 🌸\nوصلت قطعتك (${prep.it.title}) وتم فرزها في كيسك رقم #${prep.cust.bag_number} وجاهزة للتسليم ✨`;
      delivery = await sendPhoneWhatsApp({
        phone: prep.cust.phone,
        jid: prep.cust.jid,
        contactName: prep.cust.name,
        text: msg,
      });
    }
    return { ok: true, item: prep.it, delivery: { delivery } };
  }

  return {};
}
