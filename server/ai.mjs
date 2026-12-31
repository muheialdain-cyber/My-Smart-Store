import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { db, getSettings, getCustomerSummary, getActiveBatch, getKnownSupplierPhones, reclassifyContact, UPLOADS_DIR } from './db.mjs';
import { calculateSheinPricing, buildQuoteReplyAr, buildInvoiceTextAr, formatDualPrice } from './pricing.mjs';
import { extractSheinLinksAndSku, lookupSheinProduct, buildSheinSearchUrl } from './shein.mjs';
import { classifyContactFromContent } from './classifier.mjs';

const CONFIRM_REGEX = /(اعتمد|أعتمد|اضيف|أضيف|ضيفي|سجلي|احجزي|خذيه|اطلبي|أطلبي|ابغى هذا|أبغى هذا|اريده|أريده|موافقة|تمام ضيفي|تم اعتمد)/i;
const BALANCE_REGEX = /(كم حساب|كم الاجمال|كم الإجمال|فاتورت|الفاتور|كم علي|كم الباقي|كم المتبقي|حسابي)/i;
const STATUS_REGEX = /(وين طلب|فين طلب|متى توصل|متى يوصل|وصلت طلب|حالة الطلب|شحنتي)/i;
const SIZE_ASCII_REGEX = /(?:مقاس|size|سايز)?\s*\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|0XL|1XL|3[5-9]|4[0-4])\b/i;
const SIZE_AR_REGEX = /(سمول|ميديم|لارج|اكس لارج|إكس لارج|فري سايز)/i;
const COLOR_REGEX = /(أسود|اسود|أبيض|ابيض|بيج|وردي|زهري|أحمر|احمر|كحلي|أزرق|ازرق|أخضر|اخضر|بني|رمادي|ذهبي|فضي|موف|بنفسجي|أصفر|اصفر|عنابي|سماوي)/i;
const QTY_REGEX = /(?:عدد|حبتين|قطعتين|كمية)\s*(\d+)|(\d+)\s*(?:حبة|حبات|قطع|قطعة)/i;

function extractAttributesLocal(text = '') {
  const sizeAscii = text.match(SIZE_ASCII_REGEX);
  const sizeAr = text.match(SIZE_AR_REGEX);
  const colorMatch = text.match(COLOR_REGEX);
  let quantity = 1;
  if (/حبتين|قطعتين|اثنتين|ثنتين/.test(text)) quantity = 2;
  else if (/ثلاث|3\s*(حبات|قطع)/.test(text)) quantity = 3;
  else {
    const qm = text.match(QTY_REGEX);
    if (qm) quantity = Math.max(1, Number(qm[1] || qm[2] || 1));
  }
  return {
    size: sizeAscii ? sizeAscii[1].toUpperCase() : sizeAr ? sizeAr[1] : '',
    color: colorMatch ? colorMatch[1] : '',
    quantity,
  };
}

function normalizeArabicText(s = '') {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

export function matchCatalogWithCandidates(text = '', catalogOverride = null) {
  const items = catalogOverride || db.prepare('SELECT * FROM catalog_items WHERE in_stock = 1').all();
  const normalized = normalizeArabicText(text);
  if (!normalized || items.length === 0) return { bestMatch: null, candidates: [] };

  const queryTokens = normalized.split(/[\s,،.\-\/_|()]+/).filter((w) => w.length >= 2);
  const scored = [];

  for (const item of items) {
    let score = 0;
    const normSku = normalizeArabicText(item.sku || '');
    if (normSku && normalized.includes(normSku)) score += 12;

    const itemText = normalizeArabicText(`${item.title} ${item.keywords} ${item.category} ${item.supplier_name}`);
    const words = Array.from(new Set(itemText.split(/[\s,،.\-\/_|()]+/).filter((w) => w.length >= 2)));
    for (const w of words) {
      if (normalized.includes(w)) score += w.length >= 4 ? 3 : 2;
    }
    for (const qt of queryTokens) {
      if (qt.length >= 3 && itemText.includes(qt) && !words.includes(qt)) score += 1;
    }
    if (score > 0) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  return {
    bestMatch: scored.length > 0 && scored[0].score >= 3 ? scored[0].item : null,
    candidates: scored.slice(0, 3).map((s) => s.item),
  };
}

function matchCatalogLocal(text = '') {
  return matchCatalogWithCandidates(text).bestMatch;
}

export async function analyzeWithGemini({
  apiKey,
  model,
  customer,
  text,
  imageLocalPath,
  imageBase64,
  imageMime,
  catalogItems,
  recentMessages = [],
}) {
  const ai = new GoogleGenAI({ apiKey });

  const catalogSummary = catalogItems
    .slice(0, 45)
    .map(
      (c) =>
        `[ID:${c.id}] ${c.title} | قسم:${c.category} | كلمات:${c.keywords} | كود:${c.sku} | مورد:${c.supplier_name} | بيع:${c.sell_sar}ر.س / ${c.sell_yer}ر.ي`
    )
    .join('\n');

  const historyText = recentMessages
    .slice(-6)
    .map((m) => `${m.direction === 'in' ? 'الزبونة' : 'المتجر'}: ${m.body || '[صورة]'}`)
    .join('\n');

  const systemInstruction = `أنتِ مساعدة ذكية لتطبيق «متجري الذكي» للتسوق عبر واتساب في اليمن/السعودية (ملابس شي إن SHEIN وأدوات منزلية وتجميل).
مهمتك تحليل رسائل وصور جهات الاتصال بدقة وإرجاع JSON منظم فقط:
- صنّفي المرسل في contact_type:
  * "customer": زبونة تستفسر عن منتج أو تطلب من شي إن أو الكتالوج أو تسأل عن حسابها/سلتها.
  * "supplier": تاجر أو مورد أدوات منزلية/تجميل يعرض بضاعة جملة أو قوائم أسعار أو يتحدث عن توريد/فواتير موردين.
  * "other": محادثة عائلية/شخصية، رمز تحقق/بنك، أو مندوب/شركة شحن لا علاقة له بالشراء.
- إذا أرسلت الزبونة صورة من موقع SHEIN أو صورة منتج عادية:
  * استخرجي اسم المنتج الدقيق في product_title، وكود SKU إن ظهر في sku.
  * استخرجي السعر الأحمر بعد الخصم إن ظهر في الصورة (visible_red_price) والسعر الأصلي (visible_original_price) والعملة (SAR أو USD أو YER).
  * حتى لو لم يظهر سعر أو كود في الصورة، استخرجي search_keywords_en (3-6 كلمات إنجليزية دقيقة للبحث في شي إن مثل "women floral summer maxi dress" أو "nonstick pancake pan") و search_keywords_ar بالعربية و visual_description_ar لوصف المنتج (اللون/النوع/المقاس).
- إذا كانت الصورة أو الرسالة تطابق منتجاً من كتالوج التجار المحليين أدناه، حددي matched_catalog_id واجعلي source_type = "supplier".
- إذا أكدت الزبونة الطلب (مثل: اعتمدي، أضيفيه، خذيه، سجلي لي مقاس M)، اجعلي intent = "confirm_order".
- إذا سألت عن حسابها أو الفاتورة أو المتبقي، اجعلي intent = "check_balance".
- إذا سألت عن حالة طلبيتها أو وصولها، اجعلي intent = "order_status".
- اكتبي رداً عربياً لطيفاً ومختصراً باللهجة العربية الدافئة في reply_ar.

كتالوج التجار المحليين الحالي:
${catalogSummary || '(لا توجد منتجات محلية بعد)'}

آخر رسائل المحادثة مع (${customer?.name || 'الزبونة'}):
${historyText || '(بداية المحادثة)'}`;

  const inputParts = [
    {
      type: 'text',
      text: `رسالة المرسل الحالية: ${text || '(أرسلت صورة بدون نص)'}`,
    },
  ];

  if (imageBase64) {
    const cleanB64 = String(imageBase64).replace(/^data:[^;]+;base64,/, '');
    inputParts.push({
      type: 'image',
      data: cleanB64,
      mime_type: imageMime || 'image/jpeg',
    });
  } else if (imageLocalPath && fs.existsSync(imageLocalPath)) {
    const ext = path.extname(imageLocalPath).toLowerCase();
    const mimeType =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const b64 = fs.readFileSync(imageLocalPath).toString('base64');
    inputParts.push({
      type: 'image',
      data: b64,
      mime_type: mimeType,
    });
  }

  const schema = {
    type: 'object',
    properties: {
      contact_type: { type: 'string', enum: ['customer', 'supplier', 'other'] },
      intent: {
        type: 'string',
        enum: ['price_inquiry', 'confirm_order', 'check_balance', 'order_status', 'general_chat', 'needs_human'],
      },
      source_type: { type: 'string', enum: ['shein', 'supplier', 'unknown'] },
      product_title: { type: 'string' },
      sku: { type: 'string' },
      visible_red_price: { type: 'number' },
      visible_original_price: { type: 'number' },
      visible_currency: { type: 'string', enum: ['SAR', 'USD', 'YER', 'UNKNOWN'] },
      size: { type: 'string' },
      color: { type: 'string' },
      quantity: { type: 'integer' },
      matched_catalog_id: { type: 'integer' },
      search_keywords_en: { type: 'string' },
      search_keywords_ar: { type: 'string' },
      visual_description_ar: { type: 'string' },
      reply_ar: { type: 'string' },
    },
    required: ['intent', 'source_type', 'reply_ar'],
  };

  const interaction = await ai.interactions.create({
    model: model || 'gemini-helium',
    system_instruction: systemInstruction,
    input: inputParts,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  });

  const rawText = interaction.output_text || '{}';
  return JSON.parse(rawText);
}

/**
 * Full multimodal customer message pipeline:
 * 1) Classifies sender (customer vs supplier vs other) when not manually locked.
 * 2) Understands text, image, SHEIN link, SKU, catalog product, confirmation, or balance query.
 * 3) Uses Gemini Interactions API if API key is set; otherwise uses smart local Arabic engine.
 * 4) Auto-quotes or auto-adds confirmed item to customer's cart when appropriate.
 * 5) Returns { analysis, replyText, createdItem, quotedItem } for auto-send or wife approval!
 */
export async function processCustomerMessage({ customer, body = '', mediaUrl = '', mediaType = 'text' }) {
  const settings = getSettings();
  const text = (body || '').trim();
  const knownSupplierPhones = getKnownSupplierPhones();

  // Fast heuristic classification before calling Gemini or generating customer replies
  const preClass = classifyContactFromContent({
    text,
    contactName: customer.name,
    phone: customer.phone,
    mediaType,
    knownSupplierPhones,
  });

  if (customer.classification_source !== 'manual' && preClass.contactType !== 'customer') {
    const updated = reclassifyContact(customer.id, preClass.contactType, 'auto');
    if (updated && updated.contact_type !== 'customer') {
      return {
        skipReply: true,
        contactClassification: preClass,
        analysis: { intent: 'classified_non_customer', contact_type: updated.contact_type, reason: preClass.reason },
        replyText: '',
        createdItem: null,
      };
    }
  }

  if (customer.contact_type && customer.contact_type !== 'customer') {
    return {
      skipReply: true,
      analysis: { intent: 'non_customer_muted', contact_type: customer.contact_type },
      replyText: '',
      createdItem: null,
    };
  }

  const sheinExtracted = extractSheinLinksAndSku(text);
  const localAttrs = extractAttributesLocal(text);
  const catalogItems = db.prepare('SELECT * FROM catalog_items WHERE in_stock = 1').all();
  const recentMessages = db
    .prepare('SELECT * FROM messages WHERE customer_id = ? ORDER BY id DESC LIMIT 8')
    .all(customer.id)
    .reverse();

  let geminiResult = null;
  let usedGemini = false;
  const imageLocalPath =
    mediaType === 'image' && mediaUrl
      ? path.join(UPLOADS_DIR, path.basename(mediaUrl))
      : '';

  // 1. Try Gemini Vision / Multimodal AI if key is configured (via .env or settings)
  const effectiveGeminiKey = (process.env.GEMINI_API_KEY || settings.gemini_api_key || '').trim();
  if (effectiveGeminiKey.length > 10) {
    try {
      geminiResult = await analyzeWithGemini({
        apiKey: effectiveGeminiKey,
        model: settings.gemini_model || 'gemini-helium',
        customer,
        text,
        imageLocalPath,
        catalogItems,
        recentMessages,
      });
      usedGemini = true;
    } catch (err) {
      console.error('[AI] Gemini call failed, falling back to local engine:', err.message);
    }
  }

  // Apply Gemini contact classification if contact isn't manually locked
  if (usedGemini && geminiResult?.contact_type && customer.classification_source !== 'manual') {
    const postClass = classifyContactFromContent({
      text,
      contactName: customer.name,
      phone: customer.phone,
      mediaType,
      knownSupplierPhones,
      aiSuggestedType: geminiResult.contact_type,
    });
    if (postClass.contactType !== 'customer') {
      const updated = reclassifyContact(customer.id, postClass.contactType, 'auto');
      if (updated && updated.contact_type !== 'customer') {
        return {
          skipReply: true,
          usedGemini,
          contactClassification: postClass,
          analysis: { ...geminiResult, contact_type: updated.contact_type, reason: postClass.reason },
          replyText: '',
          createdItem: null,
        };
      }
    }
  }

  // 2. Determine intent (Gemini or smart local fallback)
  let intent = geminiResult?.intent || 'general_chat';
  if (!usedGemini) {
    if (BALANCE_REGEX.test(text)) intent = 'check_balance';
    else if (STATUS_REGEX.test(text)) intent = 'order_status';
    else if (CONFIRM_REGEX.test(text)) intent = 'confirm_order';
    else if (sheinExtracted.primaryUrl || sheinExtracted.sku || mediaType === 'image' || matchCatalogLocal(text)) {
      intent = 'price_inquiry';
    }
  }

  const size = geminiResult?.size || localAttrs.size;
  const color = geminiResult?.color || localAttrs.color;
  const quantity = Math.max(1, Number(geminiResult?.quantity || localAttrs.quantity || 1));

  // Case A: Customer asks for balance / invoice
  if (intent === 'check_balance') {
    const summary = getCustomerSummary(customer.id);
    const replyText = buildInvoiceTextAr(summary, settings.store_name);
    return {
      usedGemini,
      analysis: { intent: 'check_balance', ...geminiResult },
      replyText,
      createdItem: null,
    };
  }

  // Case B: Customer asks for order status
  if (intent === 'order_status') {
    const summary = getCustomerSummary(customer.id);
    const active = (summary.items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
    const statusLabels = {
      confirmed: 'مؤكد (بانتظار رفع الدفعة)',
      ordered: 'تم طلبه بنجاح',
      shipping: 'في الطريق (قيد الشحن)',
      arrived: 'وصلت الشحنة (جاري الفرز)',
      sorted: 'تم الفرز وجاهز للاستلام ✅',
      delivered: 'تم التسليم',
    };
    let replyText = `أهلاً بكِ يا ${customer.name} 🌸\n`;
    if (active.length === 0) {
      replyText += 'لا توجد لديكِ طلبات مؤكدة حالياً. أرسلي صورة أو رابط أي منتج وسنحسبه لكِ فوراً!';
    } else {
      replyText += `📦 حالة طلباتك (كيس رقم #${customer.bag_number}):\n`;
      active.slice(0, 10).forEach((it, idx) => {
        replyText += `${idx + 1}. ${it.title} — *${statusLabels[it.status] || it.status}*\n`;
      });
      replyText += `\n💳 المتبقي: *${formatDualPrice(summary.totals.remaining_sar, summary.totals.remaining_yer, settings)}*`;
    }
    return { usedGemini, analysis: { intent: 'order_status', ...geminiResult }, replyText, createdItem: null };
  }

  // Case C: Customer confirms adding the last quoted item (only if already priced > 0!)
  if (intent === 'confirm_order') {
    const lastQuoted = db
      .prepare("SELECT * FROM order_items WHERE customer_id = ? AND status = 'quoted' AND unit_sell_sar > 0 ORDER BY id DESC LIMIT 1")
      .get(customer.id);

    if (!lastQuoted) {
      const unpriced = db
        .prepare("SELECT * FROM order_items WHERE customer_id = ? AND status = 'quoted' AND unit_sell_sar <= 0 ORDER BY id DESC LIMIT 1")
        .get(customer.id);
      if (unpriced) {
        return {
          usedGemini,
          analysis: { intent: 'confirm_order', needs_red_price: true, quoted_item_id: unpriced.id, ...geminiResult },
          replyText: `وصلني تأكيدك يا ${customer.name} 🌸 جاري اعتماد السعر الأحمر للقطعة (${unpriced.title}) وسأؤكد إضافتها لسلتك فور تسعيرها ✨`,
          createdItem: null,
        };
      }
    }

    if (lastQuoted) {
      const finalSize = size || lastQuoted.size;
      const finalColor = color || lastQuoted.color;
      const finalQty = quantity > 1 ? quantity : lastQuoted.quantity;
      const batch = getActiveBatch(lastQuoted.source_type, lastQuoted.supplier_name);
      const totalSar = Number((lastQuoted.unit_sell_sar * finalQty).toFixed(2));
      const totalYer = Math.round(lastQuoted.unit_sell_yer * finalQty);

      db.prepare(`
        UPDATE order_items
        SET status = 'confirmed', batch_id = ?, size = ?, color = ?, quantity = ?, total_sell_sar = ?, total_sell_yer = ?
        WHERE id = ?
      `).run(batch.id, finalSize, finalColor, finalQty, totalSar, totalYer, lastQuoted.id);

      const updatedItem = db.prepare('SELECT * FROM order_items WHERE id = ?').get(lastQuoted.id);
      const summary = getCustomerSummary(customer.id);
      const replyText = [
        `تم اعتماد وإضافة الطلب إلى سلتك بنجاح يا ${customer.name} ✅🌸`,
        `🛍️ ${updatedItem.title}${finalSize ? ` | مقاس: ${finalSize}` : ''}${finalColor ? ` | لون: ${finalColor}` : ''}`,
        `💵 سعر القطعة: *${formatDualPrice(updatedItem.total_sell_sar, updatedItem.total_sell_yer, settings)}*`,
        `🧾 إجمالي سلتك الآن (${summary.totals.confirmed_count} قطع): *${formatDualPrice(summary.totals.total_sar, summary.totals.total_yer, settings)}*`,
        `🔖 رقم كيسك في الفرز: *#${customer.bag_number}*`,
      ].join('\n');

      return {
        usedGemini,
        analysis: { intent: 'confirm_order', confirmed_item_id: updatedItem.id, ...geminiResult },
        replyText,
        createdItem: updatedItem,
      };
    }

    // Check if they mentioned a catalog item while confirming
    const cat =
      (geminiResult?.matched_catalog_id
        ? db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(geminiResult.matched_catalog_id)
        : null) || matchCatalogLocal(text);

    if (cat) {
      const batch = getActiveBatch('supplier', cat.supplier_name);
      const rate = Number(settings.sar_to_yer_rate || 530);
      const sellSar = Number(cat.sell_sar || 0);
      const sellYer = Number(cat.sell_yer || Math.round(sellSar * rate));
      const res = db
        .prepare(`
          INSERT INTO order_items (
            customer_id, batch_id, source_type, supplier_name, title, sku, image_url,
            size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar,
            unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status
          ) VALUES (?, ?, 'supplier', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'confirmed')
        `)
        .run(
          customer.id, batch.id, cat.supplier_name, cat.title, cat.sku, cat.image_url || mediaUrl,
          size, color, quantity, sellSar, cat.cost_sar, Number((sellSar - cat.cost_sar).toFixed(2)),
          cat.cost_sar, sellSar, sellYer, Number((sellSar * quantity).toFixed(2)), Math.round(sellYer * quantity)
        );
      const created = db.prepare('SELECT * FROM order_items WHERE id = ?').get(res.lastInsertRowid);
      const summary = getCustomerSummary(customer.id);
      const replyText = [
        `تم اعتماد وإضافة *${cat.title}* إلى سلتك بنجاح ✅🌸`,
        `💵 السعر: *${formatDualPrice(created.total_sell_sar, created.total_sell_yer, settings)}*`,
        `🧾 إجمالي سلتك الآن: *${formatDualPrice(summary.totals.total_sar, summary.totals.total_yer, settings)}*`,
      ].join('\n');
      return { usedGemini, analysis: { intent: 'confirm_order', matched_catalog_id: cat.id }, replyText, createdItem: created };
    }
  }

  // Case D: Price Inquiry (SHEIN link/SKU, Catalog match, or Product photo)
  const combinedMatchQuery = [
    text,
    geminiResult?.product_title,
    geminiResult?.search_keywords_ar,
    geminiResult?.search_keywords_en,
    geminiResult?.sku,
  ]
    .filter(Boolean)
    .join(' ');
  const { bestMatch: localCatMatch, candidates: catalogCandidates } = matchCatalogWithCandidates(
    combinedMatchQuery,
    catalogItems
  );
  const matchedCatalog =
    (geminiResult?.matched_catalog_id
      ? db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(geminiResult.matched_catalog_id)
      : null) || localCatMatch;

  if (matchedCatalog) {
    const rate = Number(settings.sar_to_yer_rate || 530);
    const sellSar = Number(matchedCatalog.sell_sar || 0);
    const sellYer = Number(matchedCatalog.sell_yer || Math.round(sellSar * rate));
    const pricing = {
      red_price_sar: Number(matchedCatalog.cost_sar || 0),
      unit_sell_sar: sellSar,
      unit_sell_yer: sellYer,
      total_sell_sar: Number((sellSar * quantity).toFixed(2)),
      total_sell_yer: Math.round(sellYer * quantity),
      quantity,
    };

    // Save as 'quoted' item so if customer replies "اعتمدي", it confirms immediately!
    const qRes = db
      .prepare(`
        INSERT INTO order_items (
          customer_id, source_type, supplier_name, title, sku, image_url,
          size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar,
          unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status
        ) VALUES (?, 'supplier', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'quoted')
      `)
      .run(
        customer.id, matchedCatalog.supplier_name, matchedCatalog.title, matchedCatalog.sku,
        matchedCatalog.image_url || mediaUrl, size, color, quantity, sellSar, matchedCatalog.cost_sar,
        Number((sellSar - matchedCatalog.cost_sar).toFixed(2)), matchedCatalog.cost_sar, sellSar, sellYer,
        pricing.total_sell_sar, pricing.total_sell_yer
      );

    const replyText = buildQuoteReplyAr({
      title: matchedCatalog.title,
      sku: matchedCatalog.sku,
      size,
      color,
      pricing,
      sourceType: 'supplier',
      supplierName: matchedCatalog.supplier_name,
    });
    return {
      usedGemini,
      analysis: {
        intent: 'price_inquiry',
        source_type: 'supplier',
        matched_catalog_id: matchedCatalog.id,
        product_title: geminiResult?.product_title || matchedCatalog.title,
        quoted_item_id: qRes.lastInsertRowid,
        pricing,
      },
      replyText,
      createdItem: db.prepare('SELECT * FROM order_items WHERE id = ?').get(qRes.lastInsertRowid),
    };
  }

  // SHEIN Link / SKU / Gemini-detected product screenshot or general product photo
  const sku = geminiResult?.sku || sheinExtracted.sku;
  const productUrl = sheinExtracted.primaryUrl || '';
  const searchQuery =
    sku ||
    geminiResult?.search_keywords_en ||
    geminiResult?.product_title ||
    geminiResult?.search_keywords_ar ||
    '';
  const sheinSearchUrl = productUrl || buildSheinSearchUrl(searchQuery);

  if (productUrl || sku || geminiResult?.source_type === 'shein' || mediaType === 'image') {
    let redPrice = Number(geminiResult?.visible_red_price || 0);
    let originalPrice = Number(geminiResult?.visible_original_price || 0);
    let currency = geminiResult?.visible_currency && geminiResult.visible_currency !== 'UNKNOWN' ? geminiResult.visible_currency : 'SAR';
    let title = geminiResult?.product_title || geminiResult?.search_keywords_ar || '';
    let imageUrl = mediaUrl || '';
    let sheinLookup = null;

    if ((productUrl || sku) && redPrice <= 0) {
      sheinLookup = await lookupSheinProduct({ url: productUrl, sku, query: searchQuery });
      if (sheinLookup.ok) {
        if (sheinLookup.redPrice > 0) redPrice = sheinLookup.redPrice;
        if (sheinLookup.originalPrice > 0) originalPrice = sheinLookup.originalPrice;
        if (sheinLookup.currency) currency = sheinLookup.currency;
        if (!title && sheinLookup.title) title = sheinLookup.title;
        if (!imageUrl && sheinLookup.imageUrl) imageUrl = sheinLookup.imageUrl;
      }
    }

    const effectiveSourceType = geminiResult?.source_type === 'supplier' ? 'supplier' : 'shein';
    const displayTitle =
      title ||
      (sku ? `قطعة شي إن (${sku})` : text ? text.slice(0, 60) : 'منتج من صورة الزبونة');

    if (redPrice > 0) {
      const pricing = calculateSheinPricing({
        redPrice,
        originalPrice,
        sourceCurrency: currency === 'YER' ? 'SAR' : currency,
        quantity,
        settingsOverride: settings,
      });

      const qRes = db
        .prepare(`
          INSERT INTO order_items (
            customer_id, source_type, supplier_name, title, sku, product_url, image_url,
            size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar,
            unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status
          ) VALUES (?, 'shein', 'SHEIN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quoted')
        `)
        .run(
          customer.id, displayTitle, sku, productUrl || sheinSearchUrl, imageUrl,
          size, color, quantity, pricing.original_price_sar, pricing.red_price_sar,
          pricing.commission_sar, pricing.shipping_sar, pricing.unit_cost_sar,
          pricing.unit_sell_sar, pricing.unit_sell_yer, pricing.total_sell_sar, pricing.total_sell_yer
        );

      const replyText = buildQuoteReplyAr({
        title: displayTitle,
        sku,
        size,
        color,
        pricing,
        sourceType: 'shein',
      });
      return {
        usedGemini,
        analysis: {
          intent: 'price_inquiry',
          source_type: effectiveSourceType,
          product_title: displayTitle,
          sku,
          productUrl: productUrl || sheinSearchUrl,
          sheinSearchUrl,
          search_keywords_en: geminiResult?.search_keywords_en || '',
          search_keywords_ar: geminiResult?.search_keywords_ar || '',
          visual_description_ar: geminiResult?.visual_description_ar || '',
          pricing,
          quoted_item_id: qRes.lastInsertRowid,
          sheinLookup,
        },
        replyText,
        createdItem: db.prepare('SELECT * FROM order_items WHERE id = ?').get(qRes.lastInsertRowid),
      };
    }

    // Found SHEIN link/SKU/image or product photo without price → queue for 1-click pricing / catalog pick!
    const qRes = db
      .prepare(`
        INSERT INTO order_items (
          customer_id, source_type, supplier_name, title, sku, product_url, image_url,
          size, color, quantity, status, notes
        ) VALUES (?, 'shein', 'SHEIN', ?, ?, ?, ?, ?, ?, ?, 'quoted', ?)
      `)
      .run(
        customer.id,
        displayTitle,
        sku,
        productUrl || sheinSearchUrl,
        imageUrl,
        size,
        color,
        quantity,
        mediaType === 'image' && !usedGemini
          ? 'صورة من الزبونة - بانتظار التسعير'
          : 'بانتظار إدخال السعر الأحمر'
      );

    const replyText =
      geminiResult?.reply_ar ||
      (sku || productUrl
        ? `وصلني طلبك يا غالية 🌸 جاري التحقق من السعر الأحمر النهائي للمنتج${sku ? ` (${sku})` : ''} وسأرد عليكِ بالسعر بالريال السعودي واليمني خلال لحظات ✨`
        : `وصلتني الصورة يا غالية 🌸 جاري تسعير المنتج${title ? ` (${title})` : ''} وسأرد عليكِ بالتكلفة بالريال السعودي واليمني فوراً ✨`);

    return {
      usedGemini,
      analysis: {
        intent: 'price_inquiry',
        source_type: effectiveSourceType,
        needs_red_price: true,
        needs_gemini_key: mediaType === 'image' && !usedGemini,
        product_title: displayTitle,
        sku,
        productUrl: productUrl || sheinSearchUrl,
        sheinSearchUrl,
        search_keywords_en: geminiResult?.search_keywords_en || '',
        search_keywords_ar: geminiResult?.search_keywords_ar || '',
        visual_description_ar: geminiResult?.visual_description_ar || '',
        catalogCandidates: catalogCandidates.map((c) => ({ id: c.id, title: c.title, sell_sar: c.sell_sar, sell_yer: c.sell_yer, supplier_name: c.supplier_name })),
        quoted_item_id: qRes.lastInsertRowid,
        sheinLookup,
      },
      replyText,
      createdItem: db.prepare('SELECT * FROM order_items WHERE id = ?').get(qRes.lastInsertRowid),
    };
  }

  // General greeting / chat
  const replyText = geminiResult?.reply_ar || settings.bot_greeting;
  return {
    usedGemini,
    analysis: { intent, ...geminiResult },
    replyText,
    createdItem: null,
  };
}

export async function analyzeAndMatchProductImage({
  messageId = null,
  text = '',
  imageLocalPath = '',
  imageBase64 = '',
  imageMime = '',
}) {
  const settings = getSettings();
  const catalogItems = db.prepare('SELECT * FROM catalog_items WHERE in_stock = 1').all();
  let msg = null;
  let customer = null;
  let effectivePath = imageLocalPath;
  let effectiveText = String(text || '').trim();

  if (messageId) {
    msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(messageId));
    if (!msg) throw new Error('الرسالة غير موجودة');
    customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(msg.customer_id);
    if (!effectivePath && msg.media_url && msg.media_url.startsWith('/uploads/')) {
      effectivePath = path.join(UPLOADS_DIR, path.basename(msg.media_url.split('?')[0]));
    }
    if (!effectiveText) effectiveText = msg.body || '';
  }

  const sheinExtracted = extractSheinLinksAndSku(effectiveText);
  const localAttrs = extractAttributesLocal(effectiveText);
  const effectiveGeminiKey = (process.env.GEMINI_API_KEY || settings.gemini_api_key || '').trim();
  let geminiResult = null;
  let usedGemini = false;

  if (effectiveGeminiKey.length > 10) {
    try {
      geminiResult = await analyzeWithGemini({
        apiKey: effectiveGeminiKey,
        model: settings.gemini_model || 'gemini-helium',
        customer,
        text: effectiveText,
        imageLocalPath: effectivePath,
        imageBase64,
        imageMime,
        catalogItems,
      });
      usedGemini = true;
    } catch (err) {
      console.error('[AI Analyze Image] Gemini failed:', err.message);
    }
  }

  const sku = geminiResult?.sku || sheinExtracted.sku || '';
  const title = geminiResult?.product_title || geminiResult?.search_keywords_ar || '';
  const searchQuery =
    sku ||
    geminiResult?.search_keywords_en ||
    title ||
    effectiveText.replace(/\[.*?\]/g, '').trim();
  const sheinSearchUrl = sheinExtracted.primaryUrl || buildSheinSearchUrl(searchQuery);

  const combinedQuery = [
    effectiveText,
    title,
    geminiResult?.search_keywords_ar,
    geminiResult?.search_keywords_en,
    sku,
  ]
    .filter(Boolean)
    .join(' ');
  const { bestMatch, candidates } = matchCatalogWithCandidates(combinedQuery, catalogItems);
  const matchedCatalog =
    (geminiResult?.matched_catalog_id
      ? catalogItems.find((c) => c.id === Number(geminiResult.matched_catalog_id))
      : null) || bestMatch;

  let redPrice = Number(geminiResult?.visible_red_price || 0);
  let originalPrice = Number(geminiResult?.visible_original_price || 0);
  let currency =
    geminiResult?.visible_currency && geminiResult.visible_currency !== 'UNKNOWN'
      ? geminiResult.visible_currency
      : 'SAR';

  if (redPrice <= 0 && (sheinExtracted.primaryUrl || sku)) {
    const lk = await lookupSheinProduct({ url: sheinExtracted.primaryUrl, sku, query: searchQuery });
    if (lk?.ok && lk.redPrice > 0) {
      redPrice = lk.redPrice;
      if (lk.originalPrice > 0) originalPrice = lk.originalPrice;
      if (lk.currency) currency = lk.currency;
    }
  }

  const pricing =
    redPrice > 0
      ? calculateSheinPricing({
          redPrice,
          originalPrice,
          sourceCurrency: currency === 'YER' ? 'SAR' : currency,
          quantity: Number(geminiResult?.quantity || localAttrs.quantity || 1),
          settingsOverride: settings,
        })
      : null;

  return {
    ok: true,
    usedGemini,
    needsGeminiKey: !usedGemini,
    productTitle: title,
    sku,
    size: geminiResult?.size || localAttrs.size || '',
    color: geminiResult?.color || localAttrs.color || '',
    quantity: Number(geminiResult?.quantity || localAttrs.quantity || 1),
    visibleRedPrice: redPrice,
    visibleOriginalPrice: originalPrice,
    currency,
    searchKeywordsEn: geminiResult?.search_keywords_en || '',
    searchKeywordsAr: geminiResult?.search_keywords_ar || '',
    visualDescriptionAr: geminiResult?.visual_description_ar || '',
    sheinSearchUrl,
    matchedCatalog,
    catalogCandidates: candidates,
    pricing,
    suggestedReply:
      pricing
        ? buildQuoteReplyAr({
            title: title || `منتج شي إن ${sku}`.trim(),
            sku,
            size: geminiResult?.size || localAttrs.size || '',
            color: geminiResult?.color || localAttrs.color || '',
            pricing,
            sourceType: 'shein',
          })
        : geminiResult?.reply_ar || '',
  };
}
