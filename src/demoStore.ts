import {
  Batch,
  CatalogItem,
  ChatMessage,
  Customer,
  DashboardData,
  OrderItem,
  Payment,
  SettingsMap,
  WhatsAppStatus,
} from './types';
import {
  isNativeAndroid,
  fetchNativeWhatsAppStatus,
  requestNativePairingCode,
  requestNativeQrConnect,
  disconnectNativeWhatsApp,
  sendNativeWhatsAppMessage,
  fetchNativeMediaAsBase64,
  restoreNativeMediaFile,
  IncomingNativeMessage,
} from './nativeWhatsApp';
import { parseWhatsAppExportText } from './utils/whatsappExportParser';
import { classifyContactFromContent, ContactType } from './utils/contactClassifier';
import { analyzeProductWithGeminiClient, matchCatalogSmart, buildSheinSearchUrl, GeminiProductAnalysis } from './utils/geminiClient';

const STORAGE_KEY = 'my_smart_store_v2';

interface DemoState {
  nextId: number;
  settings: SettingsMap;
  customers: Customer[];
  catalog: CatalogItem[];
  batches: Batch[];
  items: OrderItem[];
  payments: Payment[];
  messages: ChatMessage[];
}

function nowStr(tsMs?: number) {
  const d = tsMs && tsMs > 0 ? new Date(tsMs) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().replace('T', ' ').slice(0, 19);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function nextBagNum(st: DemoState) {
  return Math.max(0, ...st.customers.map((x) => Number(x.bag_number || 0))) + 1;
}

function getLocalKnownSupplierPhones(st: DemoState): string[] {
  return [
    ...st.catalog.map((c) => c.supplier_phone).filter(Boolean),
    ...st.customers.filter((c) => c.contact_type === 'supplier').map((c) => c.phone).filter(Boolean),
  ];
}

function reclassifyLocalContact(
  st: DemoState,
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

function createInitialState(): DemoState {
  return {
    nextId: 1,
    settings: {
      store_name: 'متجري الذكي',
      sar_to_yer_rate: '530',
      usd_to_sar_rate: '3.75',
      shein_commission_type: 'percent',
      shein_commission_value: '15',
      shein_shipping_per_item_sar: '8',
      round_yer_to: '100',
      default_display_currency: 'BOTH',
      bot_mode: 'approve',
      whatsapp_provider: 'baileys',
      whatsapp_cloud_token: '',
      whatsapp_cloud_phone_id: '',
      whatsapp_cloud_verify_token: 'my_smart_store_verify',
      gemini_api_key: '',
      gemini_model: 'gemini-helium',
      bot_greeting:
        'أهلاً بكِ يا غالية 🌸 أرسلي لي صورة أو رابط المنتج من شي إن (أو أي منتج منزلي أو تجميل) مع المقاس المطلوب، وسأحسب لكِ السعر النهائي بالريال السعودي واليمني فوراً.',
    },
    customers: [],
    catalog: [],
    batches: [],
    items: [],
    payments: [],
    messages: [],
  };
}

function loadState(): DemoState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  const init = createInitialState();
  saveState(init);
  return init;
}

function saveState(st: DemoState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(st));
  } catch {
    // ignore
  }
}

function roundYer(amount: number, step: number) {
  if (step <= 1) return Math.round(amount);
  return Math.round(amount / step) * step;
}

function calcPricing(st: DemoState, redPrice: number, sourceCurrency = 'SAR', quantity = 1) {
  const s = st.settings;
  const sarToYer = Number(s.sar_to_yer_rate || 530);
  const usdToSar = Number(s.usd_to_sar_rate || 3.75);
  const commVal = Number(s.shein_commission_value || 15);
  const shipping = Number(s.shein_shipping_per_item_sar || 8);
  const step = Number(s.round_yer_to || 100);
  const redSar = sourceCurrency === 'USD' ? redPrice * usdToSar : redPrice;
  const commSar = s.shein_commission_type === 'fixed' ? commVal : (redSar * commVal) / 100;
  const unitSellSar = Number((redSar + commSar + shipping).toFixed(2));
  const unitSellYer = roundYer(unitSellSar * sarToYer, step);
  const qty = Math.max(1, quantity);
  return {
    original_price_sar: Number(redSar.toFixed(2)),
    red_price_sar: Number(redSar.toFixed(2)),
    commission_sar: Number(commSar.toFixed(2)),
    shipping_sar: shipping,
    unit_cost_sar: Number(redSar.toFixed(2)),
    unit_sell_sar: unitSellSar,
    unit_sell_yer: unitSellYer,
    total_sell_sar: Number((unitSellSar * qty).toFixed(2)),
    total_sell_yer: roundYer(unitSellSar * qty * sarToYer, step),
    net_profit_sar: Number((commSar * qty).toFixed(2)),
    net_profit_yer: roundYer(commSar * qty * sarToYer, step),
    quantity: qty,
  };
}

function customerSummary(st: DemoState, id: number): Customer | null {
  const c = st.customers.find((x) => x.id === id);
  if (!c) return null;
  const items = st.items.filter((i) => i.customer_id === id && i.status !== 'cancelled').sort((a, b) => b.id - a.id);
  const payments = st.payments.filter((p) => p.customer_id === id).sort((a, b) => b.id - a.id);
  const active = items.filter((i) => i.status !== 'quoted');
  const totalSar = active.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0);
  const totalYer = active.reduce((s, i) => s + Number(i.total_sell_yer || 0), 0);
  const paidSar = payments.reduce((s, p) => s + Number(p.amount_sar || 0), 0);
  const paidYer = payments.reduce((s, p) => s + Number(p.amount_yer || 0), 0);
  return {
    ...c,
    items,
    payments,
    totals: {
      confirmed_count: active.reduce((s, i) => s + i.quantity, 0),
      sorted_count: active.filter((i) => i.status === 'sorted' || i.status === 'delivered').reduce((s, i) => s + i.quantity, 0),
      total_sar: Number(totalSar.toFixed(2)),
      total_yer: Math.round(totalYer),
      paid_sar: Number(paidSar.toFixed(2)),
      paid_yer: Math.round(paidYer),
      remaining_sar: Math.max(0, Number((totalSar - paidSar).toFixed(2))),
      remaining_yer: Math.max(0, Math.round(totalYer - paidYer)),
      sar_to_yer_rate: Number(st.settings.sar_to_yer_rate || 530),
    },
  };
}

function fileToCompressedDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : '';
      if (!src || !file.type.startsWith('image/')) {
        resolve(src);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 640;
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.72));
            return;
          }
        } catch {
          // fallback to original data url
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
  if (options.body instanceof FormData) {
    const obj: Record<string, any> = {};
    const entries: Array<[string, FormDataEntryValue]> = [];
    options.body.forEach((v, k) => entries.push([k, v]));
    for (const [k, v] of entries) {
      if (typeof v === 'string') {
        obj[k] = v;
      } else if (v instanceof File && v.size > 0) {
        obj.media_name = v.name;
        obj.media_mime = v.type || '';
        if (v.name.toLowerCase().endsWith('.txt') || v.type === 'text/plain') {
          obj.file_text = await v.text();
        }
        if (v.size <= 3 * 1024 * 1024) {
          const dataUrl = await fileToCompressedDataUrl(v);
          if (dataUrl) {
            obj.image_url = dataUrl;
            obj.media_url = dataUrl;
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

export async function ingestIncomingPhoneMessage(incoming: IncomingNativeMessage): Promise<boolean> {
  const st = loadState();
  const evType = incoming.eventType || 'message';

  // 1) Handle remote Delete-for-Everyone without deleting from local archive!
  if (evType === 'revoke' && incoming.targetMsgId) {
    const target = st.messages.find((m) => m.wa_msg_id === incoming.targetMsgId);
    if (target && !target.is_deleted_remote) {
      target.is_deleted_remote = 1;
      target.deleted_at = nowStr();
      saveState(st);
      return true;
    }
    return false;
  }

  // 2) Handle remote Edit while preserving original text & edit history!
  if (evType === 'edit' && incoming.targetMsgId) {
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
      saveState(st);
      return true;
    }
    return false;
  }

  const cleanPhone = String(incoming.phone || '').replace(/\D+/g, '');
  const displayName = (incoming.name || cleanPhone || 'زبونة').trim();
  const text = String(incoming.body || '').trim();
  if (!text && !incoming.mediaUrl) return false;

  // Deduplicate by WhatsApp message ID if available
  if (incoming.msgId && st.messages.some((m) => m.wa_msg_id === incoming.msgId)) {
    return false;
  }

  const knownSup = getLocalKnownSupplierPhones(st);
  const preClass = classifyContactFromContent({
    text,
    contactName: displayName,
    phone: cleanPhone,
    mediaType: incoming.mediaType || 'text',
    knownSupplierPhones: knownSup,
  });

  let c = st.customers.find(
    (x) =>
      (cleanPhone && x.phone === cleanPhone) ||
      (incoming.jid && x.jid === incoming.jid) ||
      (!cleanPhone && x.name.trim().toLowerCase() === displayName.toLowerCase())
  );

  if (!c) {
    const cType = preClass.contactType;
    const bag = cType === 'customer' ? nextBagNum(st) : null;
    const defaultLabel =
      cType === 'supplier' ? `تاجر ${cleanPhone || ''}`.trim() : cType === 'other' ? `محادثة ${cleanPhone || ''}`.trim() : `زبونة #${bag}`;
    c = {
      id: ++st.nextId,
      phone: cleanPhone || displayName,
      jid: incoming.jid || (cleanPhone ? `${cleanPhone}@s.whatsapp.net` : ''),
      name: displayName || defaultLabel,
      bag_number: bag,
      city: '',
      notes: '',
      ai_enabled: cType === 'customer' ? 1 : 0,
      contact_type: cType,
      classification_source: 'auto',
      created_at: nowStr(),
      updated_at: nowStr(),
    };
    st.customers.push(c);
  } else {
    if (incoming.jid && (!c.jid || (c.jid.endsWith('@lid') && incoming.jid.endsWith('@s.whatsapp.net')))) {
      c.jid = incoming.jid;
    }
    if (cleanPhone && (!c.phone || !/^\d+$/.test(c.phone))) c.phone = cleanPhone;
    if (displayName && displayName !== cleanPhone && (c.name.startsWith('زبونة #') || c.name.startsWith('تاجر ') || c.name.startsWith('محادثة ') || c.name === c.phone)) {
      c.name = displayName;
    }
    if (c.classification_source !== 'manual' && preClass.contactType !== 'customer') {
      reclassifyLocalContact(st, c, preClass.contactType, 'auto');
    }
    c.updated_at = nowStr();
  }

  const dir = incoming.direction || 'in';
  const msgCreatedAt = nowStr(incoming.timestamp);

  // Fallback deduplication when no msgId
  if (!incoming.msgId) {
    const recent = st.messages.filter((m) => m.customer_id === c!.id && m.direction === dir);
    const lastIn = recent[recent.length - 1];
    if (lastIn && lastIn.body === (text || '[صورة منتج]') && lastIn.media_url === (incoming.mediaUrl || '')) {
      return false;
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
    is_history: incoming.isHistory || evType === 'history' ? 1 : 0,
    ai_analysis_json: '',
    status: dir === 'out' ? 'sent' : 'received',
    is_ai: 0,
    created_at: msgCreatedAt,
  });

  // Outgoing message or historical sync message: archive only, pause AI if live manual reply
  if (dir === 'out') {
    if (!incoming.isHistory && evType !== 'history') {
      c.ai_enabled = 0;
    }
    saveState(st);
    return true;
  }

  if (incoming.isHistory || evType === 'history') {
    saveState(st);
    return true;
  }

  // Only customers receive automated store bot replies
  const activeType = c.contact_type || 'customer';
  if (activeType !== 'customer') {
    saveState(st);
    return true;
  }

  if (st.settings.bot_mode !== 'manual' && c.ai_enabled) {
    const rate = Number(st.settings.sar_to_yer_rate || 530);
    let reply = st.settings.bot_greeting;
    let analysisObj: Record<string, any> = {};
    const skuMatch = text.match(/\b(s[a-z]\d{8,14})\b/i);
    const sheinLinkMatch = text.match(/https?:\/\/[^\s]*shein\.[^\s]+/i);
    const sizeMatch = text.match(/\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|3[5-9]|4[0-4])\b/i) || text.match(/(سمول|ميديم|لارج|اكس لارج|فري سايز)/i);
    const colorMatch = text.match(/(أسود|اسود|أبيض|ابيض|بيج|وردي|أحمر|احمر|كحلي|أزرق|ازرق|أخضر|اخضر|بني|رمادي|ذهبي|فضي|موف|عنابي)/i);

    let geminiResult: GeminiProductAnalysis | null = null;
    const apiKey = (st.settings.gemini_api_key || '').trim();
    if (apiKey.length > 10) {
      try {
        const recent = st.messages.filter((m) => m.customer_id === c!.id).slice(-7, -1);
        geminiResult = await analyzeProductWithGeminiClient({
          apiKey,
          model: st.settings.gemini_model || 'gemini-helium',
          text,
          imageUrl: (incoming.mediaType === 'image' || (!incoming.mediaType && incoming.mediaUrl)) ? incoming.mediaUrl : '',
          catalogItems: st.catalog,
          recentMessages: recent,
          customerName: c.name,
        });
      } catch {
        geminiResult = null;
      }
    }

    if (geminiResult?.contact_type && c.classification_source !== 'manual') {
      const postClass = classifyContactFromContent({
        text,
        contactName: c.name,
        phone: c.phone,
        mediaType: incoming.mediaType || 'text',
        knownSupplierPhones: knownSup,
        aiSuggestedType: geminiResult.contact_type,
      });
      if (postClass.contactType !== 'customer') {
        reclassifyLocalContact(st, c, postClass.contactType, 'auto');
        saveState(st);
        return true;
      }
    }

    const combinedSearchQuery = [
      text,
      geminiResult?.product_title,
      geminiResult?.search_keywords_ar,
      geminiResult?.search_keywords_en,
      geminiResult?.sku,
    ]
      .filter(Boolean)
      .join(' ');
    const { bestMatch: localCatMatch, candidates: catCandidates } = matchCatalogSmart(combinedSearchQuery, st.catalog);
    const cat =
      (geminiResult?.matched_catalog_id
        ? st.catalog.find((x) => x.id === Number(geminiResult!.matched_catalog_id))
        : null) || localCatMatch;

    const intent =
      geminiResult?.intent ||
      (/(كم حساب|فاتور|الباقي|المتبقي)/.test(text)
        ? 'check_balance'
        : /(وين طلب|متى توصل|حالة)/.test(text)
        ? 'order_status'
        : /(اعتمد|أضيف|ضيفي|خذيه|سجلي)/.test(text)
        ? 'confirm_order'
        : sheinLinkMatch || skuMatch || incoming.mediaUrl || cat
        ? 'price_inquiry'
        : 'general_chat');

    const detSize = geminiResult?.size || (sizeMatch ? sizeMatch[1].toUpperCase() : '');
    const detColor = geminiResult?.color || (colorMatch ? colorMatch[1] : '');
    const detQty = Math.max(1, Number(geminiResult?.quantity || 1));

    if (intent === 'check_balance') {
      const sum = customerSummary(st, c.id)!;
      reply = `🧾 حسابك يا ${c.name} (كيس #${c.bag_number}):\nالإجمالي: ${sum.totals!.total_sar} ر.س (${sum.totals!.total_yer.toLocaleString('en-US')} ر.ي)\nالمدفوع: ${sum.totals!.paid_sar} ر.س\nالمتبقي: *${sum.totals!.remaining_sar} ر.س (${sum.totals!.remaining_yer.toLocaleString('en-US')} ر.ي)* 🌸`;
    } else if (intent === 'order_status') {
      reply = `أهلاً ${c.name} 🌸 طلباتك مسجلة في الكيس رقم #${c.bag_number} وجاري متابعتها وتحديث حالتها أولاً بأول ✨`;
    } else if (intent === 'confirm_order') {
      const lastQuoted = [...st.items]
        .reverse()
        .find((i) => i.customer_id === c!.id && i.status === 'quoted' && i.unit_sell_sar > 0);
      if (lastQuoted) {
        lastQuoted.status = 'confirmed';
        if (detSize) lastQuoted.size = detSize;
        if (detColor) lastQuoted.color = detColor;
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
            metrics: { pieces: 0, sortedPieces: 0, totalSellSar: 0, totalSellYer: 0, totalCostSar: 0, netProfitSar: 0, netProfitYer: 0 },
          };
          st.batches.unshift(batch);
        }
        lastQuoted.batch_id = batch.id;
        const sum = customerSummary(st, c.id)!;
        reply = `تم اعتماد وإضافة *${lastQuoted.title}* إلى سلتك يا ${c.name} ✅🌸\n🧾 إجمالي سلتك الآن (${sum.totals!.confirmed_count} قطع): *${sum.totals!.total_sar} ر.س (${sum.totals!.total_yer.toLocaleString('en-US')} ر.ي)*\n🔖 رقم كيسك: *#${c.bag_number}*`;
      } else {
        reply = `وصلني تأكيدك يا ${c.name} 🌸 يرجى التأكد من تسعير القطعة أولاً وسنضيفها لسلتك فوراً (كيس #${c.bag_number}) ✨`;
      }
    } else if (cat) {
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
        original_price_sar: cat.sell_sar,
        red_price_sar: cat.cost_sar,
        commission_sar: Number((cat.sell_sar - cat.cost_sar).toFixed(2)),
        shipping_sar: 0,
        unit_cost_sar: cat.cost_sar,
        unit_sell_sar: cat.sell_sar,
        unit_sell_yer: cat.sell_yer || Math.round(cat.sell_sar * rate),
        total_sell_sar: Number((cat.sell_sar * detQty).toFixed(2)),
        total_sell_yer: Math.round((cat.sell_yer || Math.round(cat.sell_sar * rate)) * detQty),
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
      reply = `أهلاً بكِ يا غالية 🌸\n🛍️ ${cat.title} (${cat.supplier_name})\n💰 السعر: *${qItem.unit_sell_sar} ر.س (${qItem.unit_sell_yer.toLocaleString('en-US')} ر.ي)*\nردي بـ «اعتمدي» لإضافته لسلتك فوراً ✨`;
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
          notes: 'تسعير ذكي تلقائي من الصورة',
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
        reply = `أهلاً بكِ يا غالية 🌸\n🛍️ ${detTitle}${detSku ? ` (${detSku})` : ''}\n❤️ السعر الأحمر: ${p.red_price_sar} ر.س\n💰 السعر النهائي شامل العمولة والشحن: *${p.unit_sell_sar} ر.س (${p.unit_sell_yer.toLocaleString('en-US')} ر.ي)*\n\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* مع المقاس واللون ✨`;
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
          catalogCandidates: catCandidates.map((x) => ({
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
          `وصلني طلبك يا غالية 🌸 جاري التحقق من السعر النهائي للمنتج (${detTitle}) وسأرد عليكِ بالسعر بالريال السعودي واليمني خلال لحظات ✨`;
      }
    } else if (geminiResult?.reply_ar) {
      reply = geminiResult.reply_ar;
    }

    const isAuto = st.settings.bot_mode === 'auto' && !analysisObj.needs_red_price;
    let delivered = false;
    let sentWaId = '';
    if (isAuto) {
      const del = await sendNativeWhatsAppMessage({
        phone: c.phone,
        jid: c.jid,
        contactName: c.name,
        text: reply,
      });
      delivered = del.delivered;
      sentWaId = del.msgId || '';
    }

    st.messages.push({
      id: ++st.nextId,
      customer_id: c.id,
      direction: 'out',
      body: reply,
      media_url: '',
      media_type: 'text',
      wa_msg_id: sentWaId,
      wa_timestamp: Date.now(),
      ai_analysis_json: JSON.stringify(analysisObj),
      status: isAuto && delivered ? 'sent' : 'draft',
      is_ai: 1,
      created_at: nowStr(),
    });
  }

  saveState(st);
  return true;
}

export async function handleDemoRequest(url: string, options: RequestInit = {}): Promise<any> {
  const method = (options.method || 'GET').toUpperCase();
  const [pathname, qs] = url.split('?');
  const params = new URLSearchParams(qs || '');
  const body = await readBody(options);
  const st = loadState();
  const rate = Number(st.settings.sar_to_yer_rate || 530);
  const onAndroid = isNativeAndroid();

  // Route real WhatsApp control endpoints directly to the embedded native phone engine on Android APK!
  if (onAndroid) {
    if (pathname === '/api/whatsapp/status') {
      return await fetchNativeWhatsAppStatus(st.settings.bot_mode);
    }
    if (pathname === '/api/whatsapp/pairing-code' && method === 'POST') {
      return await requestNativePairingCode(String(body.phone || ''), st.settings.bot_mode);
    }
    if (pathname === '/api/whatsapp/connect' && method === 'POST') {
      if (body.phone) {
        return await requestNativePairingCode(String(body.phone), st.settings.bot_mode);
      }
      return await requestNativeQrConnect(st.settings.bot_mode);
    }
    if (pathname === '/api/whatsapp/disconnect' && method === 'POST') {
      return await disconnectNativeWhatsApp(Boolean(body.clearAuth), st.settings.bot_mode);
    }
  }

  const waStatus: WhatsAppStatus = onAndroid
    ? await fetchNativeWhatsAppStatus(st.settings.bot_mode)
    : {
        provider: st.settings.whatsapp_provider,
        status: 'disconnected',
        qrDataUrl: '',
        pairingCode: '',
        phoneInfo: null,
        lastError:
          method === 'POST' && (pathname === '/api/whatsapp/connect' || pathname === '/api/whatsapp/pairing-code')
            ? 'لإصدار كود الربط الفعلي، استخدم تطبيق الأندرويد المثبت على هاتفك أو نسخة الكمبيوتر (أو أدخل رابط المتجر أدناه).'
            : '',
        botMode: st.settings.bot_mode,
      };

  if (pathname === '/api/dashboard') {
    const active = st.items.filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
    const revSar = active.reduce((s, i) => s + i.total_sell_sar, 0);
    const revYer = active.reduce((s, i) => s + i.total_sell_yer, 0);
    const costSar = active.reduce((s, i) => s + i.unit_cost_sar * i.quantity, 0);
    const profitSar = active.reduce((s, i) => s + i.commission_sar * i.quantity, 0);
    const paidSar = st.payments.reduce((s, p) => s + p.amount_sar, 0);
    const paidYer = st.payments.reduce((s, p) => s + p.amount_yer, 0);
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
        has_gemini_key: Boolean(st.settings.gemini_api_key),
      },
      stats: {
        customersCount: st.customers.filter((c) => (c.contact_type || 'customer') === 'customer').length,
        suppliersCount: st.customers.filter((c) => c.contact_type === 'supplier').length,
        totalPieces: active.reduce((s, i) => s + i.quantity, 0),
        pendingDrafts: drafts.length,
        quotedItems: st.items.filter((i) => i.status === 'quoted').length,
        awaitingSort: active.filter((i) => i.status === 'arrived').reduce((s, i) => s + i.quantity, 0),
        sortedItems: active.filter((i) => i.status === 'sorted' || i.status === 'delivered').reduce((s, i) => s + i.quantity, 0),
        catalogCount: st.catalog.length,
        batchesCount: st.batches.length,
        totalRevenueSar: Number(revSar.toFixed(2)),
        totalRevenueYer: Math.round(revYer),
        totalCostSar: Number(costSar.toFixed(2)),
        totalProfitSar: Number(profitSar.toFixed(2)),
        totalProfitYer: Math.round(profitSar * rate),
        totalPaidSar: Number(paidSar.toFixed(2)),
        totalPaidYer: Math.round(paidYer),
        totalRemainingSar: Math.max(0, Number((revSar - paidSar).toFixed(2))),
        totalRemainingYer: Math.max(0, Math.round(revYer - paidYer)),
      },
      recentDrafts: drafts.slice(0, 10),
    };
    return out;
  }

  if (
    pathname === '/api/whatsapp/status' ||
    pathname === '/api/whatsapp/connect' ||
    pathname === '/api/whatsapp/pairing-code' ||
    pathname === '/api/whatsapp/disconnect'
  ) {
    return waStatus;
  }

  if (pathname === '/api/settings') {
    if (method === 'PUT') {
      st.settings = { ...st.settings, ...body };
      saveState(st);
    }
    return st.settings;
  }

  if (pathname === '/api/demo/clear' || pathname === '/api/store/reset') {
    const fresh = createInitialState();
    fresh.settings = st.settings;
    saveState(fresh);
    return { ok: true };
  }

  if (pathname === '/api/backup/export') {
    const mediaUrls = new Set<string>();
    for (const m of st.messages) {
      if (m.media_url && /\/wa\/media\//.test(m.media_url)) mediaUrls.add(m.media_url);
    }
    for (const it of st.items) {
      if (it.image_url && /\/wa\/media\//.test(it.image_url)) mediaUrls.add(it.image_url);
    }
    for (const ci of st.catalog) {
      if (ci.image_url && /\/wa\/media\//.test(ci.image_url)) mediaUrls.add(ci.image_url);
    }
    const mediaFiles: Array<{ filename: string; mime: string; size: number; base64: string }> = [];
    const seenFilenames = new Set<string>();
    if (onAndroid) {
      for (const u of mediaUrls) {
        const fetched = await fetchNativeMediaAsBase64(u);
        if (fetched && !seenFilenames.has(fetched.filename)) {
          seenFilenames.add(fetched.filename);
          mediaFiles.push(fetched);
        }
      }
    }
    return {
      format: 'my-smart-store-backup',
      version: 1,
      exportedAt: new Date().toISOString(),
      source: onAndroid ? 'android' : 'browser',
      counts: {
        customers: st.customers.length,
        catalog_items: st.catalog.length,
        batches: st.batches.length,
        order_items: st.items.length,
        payments: st.payments.length,
        messages: st.messages.length,
        mediaFiles: mediaFiles.length,
      },
      data: {
        settings: st.settings,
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

    if (body?.previewOnly) {
      return {
        ok: true,
        preview: true,
        format: payload?.format || 'my-smart-store-backup',
        version: Number(payload?.version || 1),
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
      };
    }

    const mode = body?.mode === 'merge' ? 'merge' : 'replace';
    const restoreSettings = body?.restoreSettings !== false;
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
        }
      } else if (b64.length < 700000) {
        const mime = mf.mime || 'image/jpeg';
        restoredUrlMap.set(fname, b64.startsWith('data:') ? b64 : `data:${mime};base64,${b64}`);
        mediaRestored++;
      }
    }

    const extractName = (u: string) => {
      const clean = String(u || '').split('?')[0];
      if (clean.startsWith('/uploads/')) return clean.slice('/uploads/'.length).split('/').pop() || '';
      const m = clean.match(/\/wa\/media\/([^/]+)$/);
      return m ? m[1] : '';
    };
    const remapMedia = (u: unknown) => {
      const url = String(u || '').trim();
      if (!url || url.startsWith('data:')) return url;
      const fn = extractName(url);
      if (fn && restoredUrlMap.has(fn)) return restoredUrlMap.get(fn)!;
      return url;
    };
    const cleanDigits = (v: unknown) =>
      String(v || '')
        .replace(/@.*$/, '')
        .replace(/\D+/g, '')
        .replace(/^00/, '');

    const stats = {
      customers: 0,
      catalog_items: 0,
      batches: 0,
      order_items: 0,
      payments: 0,
      messages: 0,
      mediaRestored,
    };

    if (restoreSettings && raw.settings) {
      st.settings = { ...st.settings, ...raw.settings };
    }

    if (mode === 'replace') {
      st.customers = inCustomers.map((c) => {
        stats.customers++;
        const ct: ContactType = ['customer', 'supplier', 'other'].includes(c.contact_type) ? c.contact_type : 'customer';
        return {
          ...c,
          id: Number(c.id),
          phone: cleanDigits(c.phone) || String(c.phone || `restored_${c.id}`),
          bag_number: c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0 ? Number(c.bag_number) : null,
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
        return { ...oi, id: Number(oi.id), customer_id: Number(oi.customer_id), image_url: remapMedia(oi.image_url) };
      });
      st.payments = inPayments.map((p) => {
        stats.payments++;
        return { ...p, id: Number(p.id), customer_id: Number(p.customer_id) };
      });
      st.messages = inMessages.map((m) => {
        stats.messages++;
        return { ...m, id: Number(m.id), customer_id: Number(m.customer_id), media_url: remapMedia(m.media_url) };
      });
    } else {
      const custIdMap = new Map<number, number>();
      for (const c of inCustomers) {
        const phone = cleanDigits(c.phone) || String(c.phone || '');
        const existing = st.customers.find((x) => (phone && x.phone === phone) || (c.jid && x.jid === c.jid));
        const ct: ContactType = ['customer', 'supplier', 'other'].includes(c.contact_type) ? c.contact_type : 'customer';
        if (existing) {
          custIdMap.set(Number(c.id), existing.id);
          if (c.classification_source === 'manual' && existing.classification_source !== 'manual') {
            reclassifyLocalContact(st, existing, ct, 'manual');
          }
          continue;
        }
        const newId = ++st.nextId;
        let bagNum = c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0 ? Number(c.bag_number) : null;
        if (bagNum !== null && st.customers.some((x) => x.bag_number === bagNum)) {
          bagNum = nextBagNum(st);
        }
        if (ct === 'customer' && !bagNum) bagNum = nextBagNum(st);
        st.customers.push({
          id: newId,
          phone: phone || `merged_${newId}`,
          jid: c.jid || '',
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
        if (st.catalog.some((x) => x.title === ci.title && x.supplier_name === ci.supplier_name && x.sku === (ci.sku || ''))) {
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
        if (st.items.some((x) => x.customer_id === cid && x.title === oi.title && x.created_at === oi.created_at)) continue;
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
        if (st.payments.some((x) => x.customer_id === cid && x.amount_sar === p.amount_sar && x.created_at === p.created_at)) continue;
        st.payments.push({ ...p, id: ++st.nextId, customer_id: cid });
        stats.payments++;
      }

      for (const m of inMessages) {
        const cid = custIdMap.get(Number(m.customer_id));
        if (!cid) continue;
        if (m.wa_msg_id && st.messages.some((x) => x.customer_id === cid && x.wa_msg_id === m.wa_msg_id)) continue;
        if (!m.wa_msg_id && st.messages.some((x) => x.customer_id === cid && x.direction === m.direction && x.body === m.body && x.created_at === m.created_at)) {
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
    saveState(st);
    return { ok: true, mode, stats };
  }

  if (pathname === '/api/ai/analyze-image' && method === 'POST') {
    const msgId = body.messageId ? Number(body.messageId) : null;
    const msg = msgId ? st.messages.find((m) => m.id === msgId) : null;
    const customer = msg ? st.customers.find((c) => c.id === msg.customer_id) : undefined;
    const effectiveText = String(body.text || msg?.body || '').trim();
    const effectiveImg =
      body.imageBase64
        ? `data:${body.imageMime || 'image/jpeg'};base64,${String(body.imageBase64).replace(/^data:[^;]+;base64,/, '')}`
        : String(body.image_url || body.media_url || msg?.media_url || '');

    let geminiResult: GeminiProductAnalysis | null = null;
    let usedGemini = false;
    const apiKey = (st.settings.gemini_api_key || '').trim();
    if (apiKey.length > 10) {
      try {
        geminiResult = await analyzeProductWithGeminiClient({
          apiKey,
          model: st.settings.gemini_model || 'gemini-helium',
          text: effectiveText,
          imageUrl: effectiveImg,
          catalogItems: st.catalog,
          customerName: customer?.name || '',
        });
        usedGemini = Boolean(geminiResult);
      } catch {
        geminiResult = null;
      }
    }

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
  }

  if (pathname === '/api/shein/lookup') {
    const red = Number(body.manualRedPrice || 0);
    const pricing = red > 0 ? calcPricing(st, red, body.sourceCurrency || 'SAR', Number(body.quantity || 1)) : null;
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
        error: red <= 0 ? 'أدخلي السعر الأحمر الظاهر في الموقع (أو استخدمي التحليل بالذكاء لصورة المنتج) لحساب السعر النهائي فوراً.' : undefined,
      },
      pricing,
      suggestedReply,
    };
  }

  if (pathname === '/api/archive/stats') {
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
  }

  if (pathname === '/api/chats') {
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
            c.phone.toLowerCase().includes(q) ||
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
  }

  const chatMsgsMatch = pathname.match(/^\/api\/chats\/(\d+)\/messages$/);
  if (chatMsgsMatch) {
    const cid = Number(chatMsgsMatch[1]);
    const q = (params.get('q') || '').trim().toLowerCase();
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

    const contactNameInput = String(body.name || '').trim();
    const phoneInput = String(body.phone || '').replace(/\D+/g, '');
    const inferredContactSender = parsed.senders.find(
      (s) => !ownerName || !s.name.toLowerCase().includes(ownerName.toLowerCase())
    )?.name;
    const finalName = contactNameInput || inferredContactSender || 'محادثة مستوردة';
    const finalPhone = phoneInput || `import_${Date.now()}`;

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
        phone: finalPhone,
        knownSupplierPhones: getLocalKnownSupplierPhones(st),
      }).contactType;

    let c = st.customers.find(
      (x) => (phoneInput && x.phone === phoneInput) || (!phoneInput && x.name.toLowerCase() === finalName.toLowerCase())
    );
    if (!c) {
      const bag = inferredType === 'customer' ? nextBagNum(st) : null;
      c = {
        id: ++st.nextId,
        phone: finalPhone,
        jid: phoneInput ? `${phoneInput}@s.whatsapp.net` : '',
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
        (ex) => ex.customer_id === c!.id && ex.direction === m.direction && ex.body === m.body && ex.created_at === m.createdAt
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
    saveState(st);
    return { ok: true, importedCount, skippedCount, senders: parsed.senders, customer: c };
  }

  const chatSendMatch = pathname.match(/^\/api\/chats\/(\d+)\/send$/);
  if (chatSendMatch && method === 'POST') {
    const cid = Number(chatSendMatch[1]);
    const cust = st.customers.find((x) => x.id === cid);
    const text = String(body.body || '');
    const delivery: { delivered: boolean; channel: string; msgId?: string } =
      onAndroid && cust
        ? await sendNativeWhatsAppMessage({ phone: cust.phone, jid: cust.jid, contactName: cust.name, text })
        : { delivered: false, channel: 'direct_launch' };
    const msg: ChatMessage = {
      id: ++st.nextId,
      customer_id: cid,
      direction: 'out',
      body: text,
      media_url: '',
      media_type: 'text',
      wa_msg_id: delivery.msgId || '',
      wa_timestamp: Date.now(),
      ai_analysis_json: '',
      status: 'sent',
      is_ai: 0,
      created_at: nowStr(),
    };
    st.messages.push(msg);
    saveState(st);
    return { ok: true, message: msg, delivery };
  }

  if (pathname === '/api/whatsapp/simulate' && method === 'POST') {
    const text = String(body.body || '');
    const mime = String(body.media_mime || '');
    const mType =
      !(body.media_url || body.image_url)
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
    const preClass = classifyContactFromContent({
      text,
      contactName: body.name || '',
      phone: body.phone || '',
      mediaType: mType,
      knownSupplierPhones: getLocalKnownSupplierPhones(st),
    });

    let c = st.customers.find((x) => (body.phone && x.phone === body.phone) || (body.name && x.name === body.name));
    if (!c) {
      const cType = explicitType || preClass.contactType;
      const bag = cType === 'customer' ? nextBagNum(st) : null;
      c = {
        id: ++st.nextId,
        phone: body.phone || `96777000${bag || st.nextId}`,
        jid: `${body.phone || st.nextId}@s.whatsapp.net`,
        name: body.name || (cType === 'supplier' ? `تاجر #${st.nextId}` : cType === 'other' ? `محادثة #${st.nextId}` : `زبونة #${bag}`),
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
      saveState(st);
      return {
        ok: true,
        customer: c,
        outcome: { handled: false, reason: `classified_${c.contact_type}` },
      };
    }

    let reply = st.settings.bot_greeting;
    const cat = st.catalog.find((item) =>
      `${item.title} ${item.keywords} ${item.sku}`
        .toLowerCase()
        .split(/[\s,،]+/)
        .some((w) => w.length >= 3 && text.toLowerCase().includes(w))
    );
    if (/(كم حساب|فاتور|الباقي|المتبقي)/.test(text)) {
      const sum = customerSummary(st, c.id)!;
      reply = `🧾 حسابك يا ${c.name} (كيس #${c.bag_number}):\nالإجمالي: ${sum.totals!.total_sar} ر.س (${sum.totals!.total_yer.toLocaleString('en-US')} ر.ي)\nالمدفوع: ${sum.totals!.paid_sar} ر.س\nالمتبقي: *${sum.totals!.remaining_sar} ر.س (${sum.totals!.remaining_yer.toLocaleString('en-US')} ر.ي)* 🌸`;
    } else if (/(وين طلب|متى توصل|حالة)/.test(text)) {
      reply = `أهلاً ${c.name} 🌸 طلباتك مسجلة في الكيس رقم #${c.bag_number} وجاري متابعتها وتحديث حالتها أولاً بأول ✨`;
    } else if (cat) {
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
      status: st.settings.bot_mode === 'auto' ? 'sent' : 'draft',
      is_ai: 1,
      created_at: nowStr(),
    };
    st.messages.push(outMsg);
    saveState(st);
    return { ok: true, customer: c, outcome: { handled: true, message: outMsg } };
  }

  const msgApprove = pathname.match(/^\/api\/messages\/(\d+)\/approve$/);
  if (msgApprove) {
    const m = st.messages.find((x) => x.id === Number(msgApprove[1]));
    let delivery: { delivered: boolean; channel: string; msgId?: string } = { delivered: false, channel: 'direct_launch' };
    if (m) {
      if (body.body) m.body = body.body;
      const cust = st.customers.find((x) => x.id === m.customer_id);
      if (onAndroid && cust) {
        delivery = await sendNativeWhatsAppMessage({
          phone: cust.phone,
          jid: cust.jid,
          contactName: cust.name,
          text: m.body,
        });
      }
      if (delivery.msgId) m.wa_msg_id = delivery.msgId;
      m.status = 'sent';
      saveState(st);
    }
    return { ok: true, delivery };
  }

  const msgReject = pathname.match(/^\/api\/messages\/(\d+)\/reject$/);
  if (msgReject) {
    const m = st.messages.find((x) => x.id === Number(msgReject[1]));
    if (m) {
      m.status = 'rejected';
      saveState(st);
    }
    return { ok: true };
  }

  if (pathname === '/api/customers') {
    if (method === 'POST') {
      const cType: ContactType = ['customer', 'supplier', 'other'].includes(body.contact_type)
        ? body.contact_type
        : 'customer';
      const bag = cType === 'customer' ? nextBagNum(st) : null;
      const c: Customer = {
        id: ++st.nextId,
        phone: body.phone,
        jid: `${body.phone}@s.whatsapp.net`,
        name: body.name,
        bag_number: bag,
        city: body.city || '',
        notes: body.notes || '',
        ai_enabled: cType === 'customer' ? 1 : 0,
        contact_type: cType,
        classification_source: 'manual',
        created_at: nowStr(),
        updated_at: nowStr(),
      };
      st.customers.push(c);
      saveState(st);
      return customerSummary(st, c.id);
    }
    const typeFilter = (params.get('type') || 'customer').trim();
    return st.customers
      .filter((c) => {
        if (typeFilter === 'all') return true;
        return (c.contact_type || 'customer') === typeFilter;
      })
      .map((c) => customerSummary(st, c.id));
  }

  const custPatch = pathname.match(/^\/api\/customers\/(\d+)$/);
  if (custPatch && method === 'PATCH') {
    const c = st.customers.find((x) => x.id === Number(custPatch[1]));
    if (c) {
      if (body.ai_enabled !== undefined) c.ai_enabled = body.ai_enabled ? 1 : 0;
      if (body.name) c.name = body.name;
      if (body.city !== undefined) c.city = body.city;
      if (body.notes !== undefined) c.notes = body.notes;
      if (body.contact_type && ['customer', 'supplier', 'other'].includes(body.contact_type)) {
        reclassifyLocalContact(st, c, body.contact_type, 'manual');
      }
      saveState(st);
    }
    return customerSummary(st, Number(custPatch[1]));
  }

  const custPay = pathname.match(/^\/api\/customers\/(\d+)\/payments$/);
  if (custPay && method === 'POST') {
    const cid = Number(custPay[1]);
    const amt = Number(body.amount || 0);
    const curr = body.currency === 'YER' ? 'YER' : 'SAR';
    st.payments.push({
      id: ++st.nextId,
      customer_id: cid,
      amount_sar: curr === 'SAR' ? amt : Number((amt / rate).toFixed(2)),
      amount_yer: curr === 'YER' ? Math.round(amt) : Math.round(amt * rate),
      currency: curr,
      method: body.method || 'كريمي',
      note: body.note || '',
      created_at: nowStr(),
    });
    saveState(st);
    return customerSummary(st, cid);
  }

  const custInvoice = pathname.match(/^\/api\/customers\/(\d+)\/send-invoice$/);
  if (custInvoice && method === 'POST') {
    const sum = customerSummary(st, Number(custInvoice[1]))!;
    const txt = `🧾 فاتورة ${st.settings.store_name} — ${sum.name} (كيس #${sum.bag_number})\nالإجمالي: ${sum.totals!.total_sar} ر.س (${sum.totals!.total_yer.toLocaleString('en-US')} ر.ي)\nالمتبقي: ${sum.totals!.remaining_sar} ر.س (${sum.totals!.remaining_yer.toLocaleString('en-US')} ر.ي)`;
    const delivery = onAndroid
      ? await sendNativeWhatsAppMessage({ phone: sum.phone, jid: sum.jid, contactName: sum.name, text: txt })
      : { delivered: false, channel: 'direct_launch' };
    return { ok: true, invoiceText: txt, delivery };
  }

  if (pathname === '/api/order-items') {
    if (method === 'POST') {
      const qty = Math.max(1, Number(body.quantity || 1));
      const isShein = body.source_type !== 'supplier';
      const p = isShein
        ? calcPricing(st, Number(body.red_price_sar || 0), body.source_currency || 'SAR', qty)
        : {
            original_price_sar: Number(body.unit_sell_sar || 0),
            red_price_sar: Number(body.red_price_sar || 0),
            commission_sar: Number(body.unit_sell_sar || 0) - Number(body.red_price_sar || 0),
            shipping_sar: 0,
            unit_cost_sar: Number(body.red_price_sar || 0),
            unit_sell_sar: Number(body.unit_sell_sar || 0),
            unit_sell_yer: Math.round(Number(body.unit_sell_sar || 0) * rate),
            total_sell_sar: Number((Number(body.unit_sell_sar || 0) * qty).toFixed(2)),
            total_sell_yer: Math.round(Number(body.unit_sell_sar || 0) * qty * rate),
          };
      // Ensure an active collecting batch exists automatically when adding items
      let batch = st.batches.find((b) => b.source_type === (isShein ? 'shein' : 'supplier') && b.status === 'collecting');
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
          metrics: { pieces: 0, sortedPieces: 0, totalSellSar: 0, totalSellYer: 0, totalCostSar: 0, netProfitSar: 0, netProfitYer: 0 },
        };
        st.batches.unshift(batch);
      }
      const item: OrderItem = {
        id: ++st.nextId,
        customer_id: Number(body.customer_id),
        batch_id: batch.id,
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
        status: (body.status || 'confirmed') as OrderItem['status'],
        sorted_at: null,
        notes: body.notes || '',
        created_at: nowStr(),
      };
      st.items.push(item);
      saveState(st);
      return { ok: true, item };
    }
    const statusFilter = params.get('status');
    return st.items
      .filter((i) => (!statusFilter ? true : i.status === statusFilter))
      .map((i) => {
        const c = st.customers.find((x) => x.id === i.customer_id);
        return { ...i, customer_name: c?.name, customer_phone: c?.phone, bag_number: c?.bag_number };
      });
  }

  const itemMatch = pathname.match(/^\/api\/order-items\/(\d+)$/);
  if (itemMatch) {
    const id = Number(itemMatch[1]);
    if (method === 'DELETE') {
      st.items = st.items.filter((x) => x.id !== id);
      saveState(st);
      return { ok: true };
    }
    if (method === 'PATCH') {
      const it = st.items.find((x) => x.id === id);
      if (it) {
        const prevStatus = it.status;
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
          }
        } else if (body.red_price_sar !== undefined) {
          const p = calcPricing(st, Number(body.red_price_sar), 'SAR', it.quantity);
          Object.assign(it, p);
        }
        if (body.status) it.status = body.status;
        if (prevStatus === 'quoted' && it.status === 'confirmed' && !it.batch_id) {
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
              metrics: { pieces: 0, sortedPieces: 0, totalSellSar: 0, totalSellYer: 0, totalCostSar: 0, netProfitSar: 0, netProfitYer: 0 },
            };
            st.batches.unshift(batch);
          }
          it.batch_id = batch.id;
        }
        saveState(st);
      }
      return it;
    }
  }

  if (pathname === '/api/catalog') {
    if (method === 'POST') {
      const costSar = Number(body.cost_sar || 0);
      const sellSar = Number(body.sell_sar || 0);
      const item: CatalogItem = {
        id: ++st.nextId,
        title: body.title || 'منتج جديد',
        category: body.category || 'أدوات منزلية',
        supplier_name: body.supplier_name || 'تاجر محلي',
        supplier_phone: body.supplier_phone || '',
        sku: body.sku || `PRD-${st.nextId}`,
        cost_sar: costSar,
        sell_sar: sellSar,
        cost_yer: Math.round(costSar * rate),
        sell_yer: Math.round(sellSar * rate),
        image_url: '',
        keywords: body.keywords || '',
        in_stock: 1,
      };
      st.catalog.unshift(item);
      saveState(st);
      return item;
    }
    return st.catalog;
  }

  const catDel = pathname.match(/^\/api\/catalog\/(\d+)$/);
  if (catDel && method === 'DELETE') {
    st.catalog = st.catalog.filter((x) => x.id !== Number(catDel[1]));
    saveState(st);
    return { ok: true };
  }

  if (pathname === '/api/batches') {
    if (method === 'POST') {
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
        metrics: { pieces: 0, sortedPieces: 0, totalSellSar: 0, totalSellYer: 0, totalCostSar: 0, netProfitSar: 0, netProfitYer: 0 },
      };
      st.batches.unshift(b);
      saveState(st);
      return b;
    }
    return st.batches.map((b) => {
      const items = st.items
        .filter((i) => i.batch_id === b.id && i.status !== 'cancelled')
        .map((i) => {
          const c = st.customers.find((x) => x.id === i.customer_id);
          return { ...i, customer_name: c?.name, customer_phone: c?.phone, bag_number: c?.bag_number };
        });
      const totalSellSar = items.reduce((s, i) => s + i.total_sell_sar, 0);
      const totalSellYer = items.reduce((s, i) => s + i.total_sell_yer, 0);
      const totalCostSar = items.reduce((s, i) => s + i.unit_cost_sar * i.quantity, 0);
      const netProfitSar = totalSellSar - totalCostSar + Number(b.coupon_discount_sar || 0) - Number(b.extra_shipping_sar || 0);
      return {
        ...b,
        items,
        metrics: {
          pieces: items.reduce((s, i) => s + i.quantity, 0),
          sortedPieces: items.filter((i) => i.status === 'sorted' || i.status === 'delivered').reduce((s, i) => s + i.quantity, 0),
          totalSellSar: Number(totalSellSar.toFixed(2)),
          totalSellYer: Math.round(totalSellYer),
          totalCostSar: Number(totalCostSar.toFixed(2)),
          netProfitSar: Number(netProfitSar.toFixed(2)),
          netProfitYer: Math.round(netProfitSar * rate),
        },
      };
    });
  }

  const batchPatch = pathname.match(/^\/api\/batches\/(\d+)$/);
  if (batchPatch && method === 'PATCH') {
    const b = st.batches.find((x) => x.id === Number(batchPatch[1]));
    if (b) {
      if (body.status) b.status = body.status;
      if (body.coupon_discount_sar !== undefined) b.coupon_discount_sar = Number(body.coupon_discount_sar);
      if (body.extra_shipping_sar !== undefined) b.extra_shipping_sar = Number(body.extra_shipping_sar);
      if (body.propagateStatus && body.status) {
        st.items
          .filter((i) => i.batch_id === b.id && !['sorted', 'delivered', 'cancelled'].includes(i.status))
          .forEach((i) => {
            i.status = body.status;
          });
      }
      saveState(st);
    }
    return b;
  }

  if (pathname === '/api/sorter/lookup') {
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
  }

  const sortMark = pathname.match(/^\/api\/sorter\/mark-sorted\/(\d+)$/);
  if (sortMark && method === 'POST') {
    const it = st.items.find((x) => x.id === Number(sortMark[1]));
    let delivery = { delivered: false, channel: 'direct_launch' };
    if (it) {
      it.status = 'sorted';
      it.sorted_at = nowStr();
      saveState(st);
      if (onAndroid && body.notifyCustomer !== false) {
        const cust = st.customers.find((x) => x.id === it.customer_id);
        if (cust) {
          const msg = `🎉 بشرى سارة يا ${cust.name} 🌸\nوصلت قطعتك (${it.title}) وتم فرزها في كيسك رقم #${cust.bag_number} وجاهزة للتسليم ✨`;
          delivery = await sendNativeWhatsAppMessage({
            phone: cust.phone,
            jid: cust.jid,
            contactName: cust.name,
            text: msg,
          });
        }
      }
    }
    return { ok: true, item: it, delivery: { delivery } };
  }

  return {};
}
