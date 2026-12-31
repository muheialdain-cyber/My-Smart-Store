import { CatalogItem, ChatMessage } from '../types';

export interface GeminiProductAnalysis {
  contact_type?: 'customer' | 'supplier' | 'other';
  intent: 'price_inquiry' | 'confirm_order' | 'check_balance' | 'order_status' | 'general_chat' | 'needs_human';
  source_type: 'shein' | 'supplier' | 'unknown';
  product_title?: string;
  sku?: string;
  visible_red_price?: number;
  visible_original_price?: number;
  visible_currency?: 'SAR' | 'USD' | 'YER' | 'UNKNOWN';
  size?: string;
  color?: string;
  quantity?: number;
  matched_catalog_id?: number;
  search_keywords_en?: string;
  search_keywords_ar?: string;
  visual_description_ar?: string;
  reply_ar?: string;
}

export function buildSheinSearchUrl(query = ''): string {
  const q = String(query || '').trim();
  if (!q) return '';
  return `https://ar.shein.com/pdsearch/${encodeURIComponent(q)}/`;
}

export function normalizeArabicForMatch(text = ''): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

export function matchCatalogSmart(
  query = '',
  catalogItems: CatalogItem[]
): { bestMatch: CatalogItem | null; candidates: CatalogItem[] } {
  const normalized = normalizeArabicForMatch(query);
  if (!normalized || catalogItems.length === 0) {
    return { bestMatch: null, candidates: [] };
  }

  const queryTokens = normalized.split(/[\s,،.\-\/_|()]+/).filter((w) => w.length >= 2);
  const scored: Array<{ item: CatalogItem; score: number }> = [];

  for (const item of catalogItems) {
    if (item.in_stock === 0) continue;
    let score = 0;
    const normSku = normalizeArabicForMatch(item.sku || '');
    if (normSku && normalized.includes(normSku)) score += 12;

    const itemText = normalizeArabicForMatch(`${item.title} ${item.keywords} ${item.category} ${item.supplier_name}`);
    const itemWords = Array.from(new Set(itemText.split(/[\s,،.\-\/_|()]+/).filter((w) => w.length >= 2)));
    for (const w of itemWords) {
      if (normalized.includes(w)) score += w.length >= 4 ? 3 : 2;
    }
    for (const qt of queryTokens) {
      if (qt.length >= 3 && itemText.includes(qt) && !itemWords.includes(qt)) {
        score += 1;
      }
    }
    if (score > 0) scored.push({ item, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const bestMatch = scored.length > 0 && scored[0].score >= 3 ? scored[0].item : null;
  const candidates = scored.slice(0, 3).map((s) => s.item);
  return { bestMatch, candidates };
}

export async function fileOrUrlToBase64(
  source: File | string
): Promise<{ base64: string; mimeType: string } | null> {
  if (!source) return null;
  try {
    if (typeof source !== 'string') {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(source);
      });
      const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (!m) return null;
      return { mimeType: m[1] || source.type || 'image/jpeg', base64: m[2] };
    }

    const clean = source.trim();
    if (!clean) return null;
    if (clean.startsWith('data:')) {
      const m = clean.match(/^data:([^;]+);base64,(.+)$/);
      if (!m) return null;
      return { mimeType: m[1] || 'image/jpeg', base64: m[2] };
    }

    const res = await fetch(clean);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.size <= 0 || blob.size > 10 * 1024 * 1024) return null;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    return { mimeType: m[1] || blob.type || 'image/jpeg', base64: m[2] };
  } catch {
    return null;
  }
}

export async function analyzeProductWithGeminiClient(opts: {
  apiKey: string;
  model?: string;
  text?: string;
  imageUrl?: string;
  imageFile?: File | null;
  catalogItems?: CatalogItem[];
  recentMessages?: ChatMessage[];
  customerName?: string;
}): Promise<GeminiProductAnalysis | null> {
  const apiKey = (opts.apiKey || '').trim();
  if (apiKey.length <= 10) return null;

  const catalogItems = opts.catalogItems || [];
  const catalogSummary = catalogItems
    .slice(0, 45)
    .map(
      (c) =>
        `[ID:${c.id}] ${c.title} | قسم:${c.category} | كلمات:${c.keywords} | كود:${c.sku} | مورد:${c.supplier_name} | بيع:${c.sell_sar}ر.س / ${c.sell_yer}ر.ي`
    )
    .join('\n');

  const historyText = (opts.recentMessages || [])
    .slice(-6)
    .map((m) => `${m.direction === 'in' ? 'الزبونة' : 'المتجر'}: ${m.body || '[صورة]'}`)
    .join('\n');

  const systemInstruction = `أنتِ مساعدة ذكية لتطبيق «متجري الذكي» للتسوق عبر واتساب في اليمن/السعودية (ملابس شي إن SHEIN وأدوات منزلية وتجميل).
مهمتك تحليل رسائل وصور الزبونات بدقة وإرجاع JSON منظم فقط:
- صنّفي المرسل في contact_type:
  * "customer": زبونة تسأل عن منتج أو ترسل صورة طلبية أو تسأل عن حسابها/سلتها.
  * "supplier": تاجر أو مورد أدوات منزلية/تجميل يعرض بضاعة جملة أو فواتير توريد.
  * "other": محادثة شخصية/عائلية أو رمز تحقق/رسالة بنكية.
- عند وجود صورة منتج أو لقطة شاشة من SHEIN:
  * استخرجي اسم المنتج الدقيق في product_title، وكود المنتج SKU (مثل sw/sz/sh...) إن ظهر في sku.
  * استخرجي السعر الأحمر بعد الخصم إن كان ظاهراً في الصورة في visible_red_price، والسعر الأصلي في visible_original_price، والعملة (SAR أو USD أو YER) في visible_currency.
  * حتى لو لم يظهر سعر أو كود في الصورة: اكتبي search_keywords_en (3-6 كلمات إنجليزية دقيقة لوصف المنتج للبحث في شي إن مثل "women floral summer maxi dress" أو "electric mini chopper") و search_keywords_ar بالعربية، و visual_description_ar بوصف مختصر (اللون/النوع/المقاس).
  * إذا طابقت الصورة أو الرسالة أي منتج في كتالوج التجار المحليين أدناه فحددي matched_catalog_id واجعلي source_type = "supplier".
- اكتبي رداً عربياً ودوداً ومختصراً في reply_ar.

كتالوج التجار المحليين الحالي:
${catalogSummary || '(لا توجد منتجات محلية مسجلة بعد)'}

آخر رسائل المحادثة مع (${opts.customerName || 'الزبونة'}):
${historyText || '(بداية المحادثة)'}`;

  const inputParts: any[] = [
    {
      type: 'text',
      text: `رسالة المرسل الحالية: ${opts.text || '(أرسلت صورة منتج بدون نص)'}`,
    },
  ];

  const imgData = opts.imageFile
    ? await fileOrUrlToBase64(opts.imageFile)
    : opts.imageUrl
    ? await fileOrUrlToBase64(opts.imageUrl)
    : null;

  if (imgData) {
    inputParts.push({
      type: 'image',
      data: imgData.base64,
      mime_type: imgData.mimeType,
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

  const { GoogleGenAI } = await import('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const interaction = await ai.interactions.create({
    model: opts.model || 'gemini-helium',
    system_instruction: systemInstruction,
    input: inputParts,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  });

  const rawText = interaction.output_text || '{}';
  return JSON.parse(rawText) as GeminiProductAnalysis;
}
