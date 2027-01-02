/**
 * Unified Arabic Bot NLU, Negation Handling, Dialect Intent Detection,
 * Fuse.js Catalog Matching, Numbered Option Selection & Human Handoff.
 * Shared identically by both Node server (`server/`) and Mobile/Web client (`src/`).
 */
import Fuse from 'fuse.js';

const ARABIC_INDIC_MAP = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

export function normalizeArabicText(s = '') {
  return String(s || '')
    .replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_INDIC_MAP[ch] || ch)
    .toLowerCase()
    .replace(/[\u0640\u064B-\u065F\u0670]/g, '') // strip tatweel & diacritics
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generic conversational & broad category words that MUST NOT trigger a false product price quote!
 */
export const GENERIC_AND_CATEGORY_STOPWORDS = new Set([
  // Broad categories
  'تجميل', 'التجميل', 'ادوات', 'الادوات', 'اداه', 'منزليه', 'المنزليه', 'منزلي', 'المنزل', 'بيت', 'البيت',
  'مطبخ', 'المطبخ', 'عطور', 'العطور', 'عنايه', 'العنايه', 'ملابس', 'الملابس', 'ازياء', 'اكسسوارات',
  'شنط', 'احذيه', 'مكياج', 'المكياج', 'ميكب', 'بشره', 'شعر', 'اجهزه', 'منتج', 'منتجات', 'بضاعه',
  'اغراض', 'اشياء', 'حاجات', 'شغلات', 'اصناف', 'اقسام', 'قسم', 'كتالوج', 'الكتالوج', 'تاجر', 'تجار',
  'محلي', 'محليه', 'شي', 'ان', 'شيان', 'shein',
  // Common inquiry / polite / Yemeni & Saudi conversational words
  'بكم', 'كم', 'سعر', 'السعر', 'سعره', 'سعرها', 'اسعار', 'الاسعار', 'قيمة', 'قيمه', 'تكلف', 'يكلف',
  'ابغي', 'ابغا', 'ابي', 'اريد', 'اريده', 'اريدها', 'ودي', 'ممكن', 'لو', 'سمحت', 'سمحتي', 'فضلك',
  'عندكم', 'عندك', 'عندي', 'موجود', 'موجوده', 'متوفر', 'متوفره', 'فيه', 'في', 'فيني', 'شوف', 'شوفي',
  'اعطيني', 'عطيني', 'ارسلي', 'رسلي', 'صور', 'صوره', 'رابط', 'لينك', 'توصيل', 'شحن', 'الشحن',
  'السلام', 'عليكم', 'وعليكم', 'رحمه', 'الله', 'مرحبا', 'اهلا', 'اهلين', 'هلا', 'حياك', 'مساء', 'صباح',
  'الخير', 'النور', 'يا', 'اختي', 'غاليه', 'حبيبتي', 'عمري', 'بس', 'فقط', 'هذا', 'هذه', 'هذي', 'ذي',
  'ذول', 'دا', 'دي', 'ايش', 'وش', 'شنو', 'شو', 'وين', 'فين', 'متي', 'كيف', 'ليش', 'عشان', 'علشان',
  'من', 'الي', 'علي', 'عن', 'مع', 'او', 'و', 'اللي', 'الي', 'حق', 'حقي', 'بتاع', 'تبع', 'لوسمحتي',
  'طيب', 'تمام', 'اوك', 'اوكي', 'ماشي', 'زين', 'حلو', 'حلوه', 'جميل', 'جميله', 'ممتاز', 'شكرا',
  'مشكوره', 'يسلمو', 'يعطيك', 'العافيه', 'ان', 'شاء', 'الله', 'بالله', 'جديد', 'اصلي', 'مقاس', 'لون',
  'حبه', 'حبتين', 'قطعه', 'قطعتين', 'قطع', 'عدد', 'كميه', 'ريال', 'سعودي', 'يمني', 'الاحمر', 'احمر',
]);

const HUMAN_HANDOFF_PATTERNS = [
  /(?:ابغي|ابغا|ابي|اريد|ممكن|ودي)\s+(?:اكلم|اتكلم|اتواصل|اتحدث|اتفاهم)\s+(?:معك|معاك|معاكي|صاحب|صاحبه|الموظفه|المسؤوله|حد|احد|بشر|انسان)/,
  /(?:كلميني|كلمني|ردي علي شخصيا|ردي علي بنفسك|حوليني|حولني|صاحبه المتجر|اكلم الموظفه|اكلمك شخصيا|اريد التحدث مع موظف|خدمه العملاء)/,
  /(?:عندي مشكله|في مشكله|فيه مشكله|مشكله في الطلب|مشكله بالطلب|شكوي|عندي شكوي|الطلب ناقص|قطعه ناقصه|ناقص قطعه|الطلب غلط|وصلني غلط|تالف|تالفه|مكسور|مكسوره|استرجاع|ارجاع|استبدال)/,
];

const NEGATION_AND_REFUSAL_PATTERNS = [
  // Direct Arabic negation before verbs / adjectives (Yemeni + Saudi + MSA)
  /(?:^|\s)(?:ما|مو|مش|مب|لا|مابا|مابي|مابغي|ماابي|ماابغي|ماابغا|ماريد|مااريد|مااريده|مااريدها|مابيه|مابيها|مابغاه|مابغاها|بدون)\s*(?:اريد|اريده|اريدها|ابغي|ابغاه|ابغاها|ابغا|ابي|ابيه|ابيها|اعتمد|تعتمد|تعتمدي|تعتمديه|تعتمدينه|اضيف|تضيف|تضيفي|تضيفيه|تضيفينه|تطلب|تطلبي|تطلبيه|تطلبينه|تسجل|تسجلي|تسجليه|تسجلينه|تحجز|تحجزي|تحجزيه|تحجزينه|اخذ|اخذه|باخذ|باخذه|يناسب|يناسبني|عجبني|يعجبني|عاجبني|حلو|حلوه|زين|زينه|كويس|مناسب|لازم|ضروري|هذي|هذا|القطعه|الطلب)/,
  /(?:^|\s)(?:ما|مو|مش|مب|لا)\s+(?:اريده|اريدها|ابغاه|ابغاها|ابيه|ابيها|احتاجه|احتاجها|اقدر|بشتري|باشتري|باخذ|باخذه|باخذها|بطلب|باطلب|ابغي|اريد|زين|حلو)/,
  /(?:^|\s)(?:كنسل|كنسلي|كنسليه|الغي|الغيه|الغاء|الغي الطلب|بطلت|هونت|غيرت رايي|تراجعت|خلاص لا|لا شكرا|لا تسجلي|لا تضيفي|لا تعتمدي|لا تعتمدينه|لا تطلبي|لا تحجزي|احذفيه|شيليه|امسحيه)/,
  /(?:^|\s)(?:غالي|غاليه|غالي شوي|غالي كثير|غالي مره|غالي جدا|سعره غالي|سعرها غالي|مرتفع|فوق ميزانيتي|كثير علي|ما ينفع|مو الحين|مش الحين|بعدين|بفكر|افكر|بشوف وارد|اشوف وارد|اخبرك بعدين)/,
];

const EXPLICIT_CONFIRM_PATTERNS = [
  /(?:^|\s)(?:اعتمد|اعتمدي|اعتمديه|اعتمديها|اعتمديلي|اعتمده|اعتماد|اكدي|اكد|اكديه)(?:\s|$)/,
  /(?:^|\s)(?:ضيفي|ضيفيه|ضيفيها|ضيفيلي|اضيفي|اضيفيه|اضيفه|اضف)(?:\s|$)/,
  /(?:^|\s)(?:سجلي|سجليه|سجليها|سجليلي|سجله)(?:\s|$)/,
  /(?:^|\s)(?:احجزي|احجزيه|احجزيها|احجزيلي|احجزه)(?:\s|$)/,
  /(?:^|\s)(?:اطلبي|اطلبيه|اطلبيها|اطلبيلي|اطلبه|طلبي لي)(?:\s|$)/,
  /(?:^|\s)(?:خذيه|خذيها|خذي لي|خذه|ابغي هذا|ابغا هذا|ابي هذا|اريد هذا|اريده|اريدها|ابغاه|ابغاها|ابيه|ابيها|اشتريه|بشتريه|باخذه|باخذها)(?:\s|$)/,
  /(?:^|\s)(?:موافقه|موافق)\s+(?:ضيفي|اعتمدي|سجلي|اطلبي|احجزي|علي السعر|بالسعر)/,
  /(?:^|\s)(?:تم|تمام|اوك|طيب|يلا|توكلنا)\s+(?:اعتمد|اعتمدي|اعتمديه|ضيفي|ضيفيه|سجلي|سجليه|اطلبي|اطلبيه|احجزي|احجزيه)/,
];

const AMBIGUOUS_SOFT_REPLIES = new Set([
  'طيب', 'تمام', 'اوك', 'اوكي', 'ok', 'okay', 'ماشي', 'زين', 'حلو', 'حلوه', 'جميل', 'جميل جدا',
  'ممتاز', 'ايوه', 'ايوة', 'ايه', 'نعم', 'صح', 'ان شاء الله', 'بشوف', 'موافق', 'موافقه', 'يعطيك العافيه', 'شكرا',
]);

const BALANCE_REGEX = /(كم حساب|كم الاجمال|فاتورت|الفاتور|كم علي|كم الباقي|كم المتبقي|حسابي|كشف حساب|كم ادفع|كم باقي|المتبقي كم)/;
const STATUS_REGEX = /(وين طلب|فين طلب|وين وصل طلب|فين وصل طلب|متي توصل|متي يوصل|وصلت طلب|حاله الطلب|شحنتي|طلبيتي وين|وصلت الشحنه|ايش صار بالطلب|وش صار بالطلب|وش صار على الطلب|متي بتوصل|اخبار الطلب|تتبع)/;

const SIZE_ASCII_REGEX = /(?:مقاس|size|سايز)?\s*\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|0XL|1XL|3[5-9]|4[0-4])\b/i;
const SIZE_AR_REGEX = /(سمول|ميديم|ميديوم|لارج|اكس لارج|فري سايز|كبير|وسط|صغير)/;
const COLOR_REGEX = /(اسود|ابيض|بيج|وردي|زهري|احمر|كحلي|ازرق|اخضر|بني|رمادي|ذهبي|فضي|موف|بنفسجي|اصفر|عنابي|سماوي|زيتي|تيفاني|لحمي|كريمي|عودي)/;
const QTY_REGEX = /(?:عدد|كميه)\s*(\d+)|(\d+)\s*(?:حبه|حبات|قطع|قطعه)/;

export function extractAttributesLocal(text = '') {
  const norm = normalizeArabicText(text);
  const sizeAscii = text.match(SIZE_ASCII_REGEX);
  const sizeAr = norm.match(SIZE_AR_REGEX);
  const colorMatch = norm.match(COLOR_REGEX);

  let quantity = 1;
  if (/حبتين|قطعتين|اثنتين|ثنتين|اثنين/.test(norm)) quantity = 2;
  else if (/ثلاث|3\s*(حبات|قطع)/.test(norm)) quantity = 3;
  else if (/اربع|4\s*(حبات|قطع)/.test(norm)) quantity = 4;
  else {
    const qm = norm.match(QTY_REGEX);
    if (qm) quantity = Math.max(1, Number(qm[1] || qm[2] || 1));
  }

  return {
    size: sizeAscii ? sizeAscii[1].toUpperCase() : sizeAr ? sizeAr[1] : '',
    color: colorMatch ? colorMatch[1] : '',
    quantity,
  };
}

export function extractMeaningfulTokens(text = '') {
  const norm = normalizeArabicText(text);
  if (!norm) return [];
  const rawTokens = norm.split(/[\s,،.؟?!؟\-_\/|():؛"']+/).filter((w) => w.length >= 2);
  return rawTokens.filter((tok) => {
    if (GENERIC_AND_CATEGORY_STOPWORDS.has(tok)) return false;
    // Also strip definite article "ال" when checking stopwords
    if (tok.startsWith('ال') && tok.length > 3 && GENERIC_AND_CATEGORY_STOPWORDS.has(tok.slice(2))) {
      return false;
    }
    return true;
  });
}

function tokenizeNormalized(str = '') {
  return normalizeArabicText(str)
    .split(/[\s,،.؟?!\-_\/|():؛"']+/)
    .filter((w) => w.length >= 2);
}

/**
 * P3-B2: Smart Catalog Matching using Arabic normalization, generic/category stopword filtering,
 * Fuse.js fuzzy matching with strict confidence threshold, and multi-match disambiguation!
 */
export function matchCatalogSmart(text = '', catalogItems = []) {
  const items = (catalogItems || []).filter((c) => c && (c.in_stock === undefined || Number(c.in_stock) !== 0));
  const normQuery = normalizeArabicText(text);
  if (!normQuery || items.length === 0) {
    return { bestMatch: null, candidates: [], ambiguous: false, reason: 'empty' };
  }

  // 1) Exact SKU match always wins unambiguously
  for (const item of items) {
    const skuNorm = normalizeArabicText(item.sku || '');
    if (skuNorm && skuNorm.length >= 3 && normQuery.includes(skuNorm)) {
      return { bestMatch: item, candidates: [item], ambiguous: false, reason: 'sku_exact' };
    }
  }

  // 2) Filter out generic & category stopwords so "تجميل" or "أدوات منزلية" NEVER falsely triggers a product!
  const meaningfulTokens = extractMeaningfulTokens(normQuery);
  if (meaningfulTokens.length === 0) {
    return { bestMatch: null, candidates: [], ambiguous: false, reason: 'generic_only' };
  }

  // Prepare normalized index strictly on title + keywords (NOT category or supplier_name!)
  const indexed = items.map((item) => {
    const normTitle = normalizeArabicText(item.title || '');
    const normKeywords = normalizeArabicText(item.keywords || '')
      .split(/[,،]+/)
      .map((k) => k.trim())
      .filter((k) => k && !GENERIC_AND_CATEGORY_STOPWORDS.has(k));
    const titleTokens = tokenizeNormalized(normTitle).filter((t) => !GENERIC_AND_CATEGORY_STOPWORDS.has(t));
    const kwTokens = normKeywords.flatMap((k) => tokenizeNormalized(k)).filter((t) => !GENERIC_AND_CATEGORY_STOPWORDS.has(t));
    return {
      item,
      normTitle,
      normKeywordsStr: normKeywords.join(' '),
      allTokens: Array.from(new Set([...titleTokens, ...kwTokens])),
    };
  });

  const cleanQuery = meaningfulTokens.join(' ');
  const fuse = new Fuse(indexed, {
    keys: [
      { name: 'normTitle', weight: 0.65 },
      { name: 'normKeywordsStr', weight: 0.35 },
    ],
    includeScore: true,
    threshold: 0.34,
    ignoreLocation: true,
    minMatchCharLength: 2,
  });

  // Search full clean query AND individual meaningful tokens, keeping best score per item
  const scoreMap = new Map();
  const recordHit = (entry, rawScore, exactTokenHits) => {
    const prev = scoreMap.get(entry.item.id);
    const adjusted = Math.max(0, rawScore - Math.min(0.18, exactTokenHits * 0.08));
    if (!prev || adjusted < prev.score) {
      scoreMap.set(entry.item.id, { item: entry.item, score: adjusted, exactTokenHits });
    }
  };

  for (const res of fuse.search(cleanQuery)) {
    const hits = meaningfulTokens.filter((qt) =>
      res.item.allTokens.some((it) => it === qt || (qt.length >= 3 && (it.includes(qt) || qt.includes(it))))
    ).length;
    if (hits > 0 || (res.score ?? 1) <= 0.25) {
      recordHit(res.item, res.score ?? 0.5, hits);
    }
  }

  // Also check direct meaningful token overlap for multi-word Arabic sentences like "بكم سعر طقم القدور الجرانيت؟"
  for (const entry of indexed) {
    let hits = 0;
    for (const qt of meaningfulTokens) {
      const bareQt = qt.startsWith('ال') && qt.length > 3 ? qt.slice(2) : qt;
      const matched = entry.allTokens.some((it) => {
        const bareIt = it.startsWith('ال') && it.length > 3 ? it.slice(2) : it;
        return (
          bareIt === bareQt ||
          (bareQt.length >= 3 && bareIt.length >= 3 && (bareIt.includes(bareQt) || bareQt.includes(bareIt)))
        );
      });
      if (matched) hits++;
    }
    if (hits > 0) {
      const ratio = hits / Math.max(1, Math.min(meaningfulTokens.length, entry.allTokens.length));
      const syntheticScore = Math.max(0.05, 0.38 - ratio * 0.30);
      recordHit(entry, syntheticScore, hits);
    }
  }

  const ranked = Array.from(scoreMap.values())
    .filter((r) => r.score <= 0.32 && (r.exactTokenHits > 0 || r.score <= 0.22))
    .sort((a, b) => a.score - b.score || b.exactTokenHits - a.exactTokenHits);

  if (ranked.length === 0) {
    return { bestMatch: null, candidates: [], ambiguous: false, reason: 'no_confident_match' };
  }

  // If 2+ products match closely -> ask customer with numbered options instead of guessing!
  if (ranked.length >= 2) {
    const gap = ranked[1].score - ranked[0].score;
    const tiedHits = ranked[0].exactTokenHits <= ranked[1].exactTokenHits;
    if (gap <= 0.10 || (tiedHits && ranked[1].score <= 0.28)) {
      return {
        bestMatch: null,
        candidates: ranked.slice(0, 4).map((r) => r.item),
        ambiguous: true,
        reason: 'multiple_matches',
      };
    }
  }

  return {
    bestMatch: ranked[0].item,
    candidates: ranked.slice(0, 3).map((r) => r.item),
    ambiguous: false,
    reason: 'confident_match',
  };
}

/**
 * Parse a numbered reply like "1", "رقم 2", "الأول", "الثاني", "الثالث" when options were just presented.
 */
export function parseNumberedOptionChoice(text = '', maxOptions = 4) {
  const norm = normalizeArabicText(text);
  if (!norm || norm.length > 30) return null;
  if (NEGATION_AND_REFUSAL_PATTERNS.some((re) => re.test(norm))) return null;

  const numMatch = norm.match(/^(?:رقم\s*|خيار\s*|اختيار\s*|الاختيار\s*|ابغي\s*|ابي\s*|اريد\s*)?([1-9])(?:\s|$|\.)/);
  if (numMatch) {
    const idx = Number(numMatch[1]) - 1;
    if (idx >= 0 && idx < maxOptions) return idx;
  }
  const stripped = norm.replace(/^(?:اختار|ابغي|ابي|اريد|خذ|خذي|عطيني|اعطيني)\s+/, '');
  if (/^(?:الاول|الاولي|اول واحد|اول وحده)$/.test(stripped)) return 0;
  if (/^(?:الثاني|الثانيه|ثاني واحد|ثاني وحده)$/.test(stripped) && maxOptions >= 2) return 1;
  if (/^(?:الثالث|الثالثه|ثالث واحد|ثالث وحده)$/.test(stripped) && maxOptions >= 3) return 2;
  if (/^(?:الرابع|الرابعه)$/.test(stripped) && maxOptions >= 4) return 3;
  return null;
}

/**
 * P3-B1, P3-B2, P3-B5: Primary Arabic dialect intent classifier.
 */
export function detectCustomerIntent(text = '', context = {}) {
  const norm = normalizeArabicText(text);
  const attrs = extractAttributesLocal(text);
  const pendingOptions = Array.isArray(context.pendingOptions) ? context.pendingOptions : [];
  const hasQuotedItem = Boolean(context.hasQuotedItem);

  if (!norm) {
    return { intent: 'general_chat', attrs, optionIndex: null, negated: false };
  }

  // 1) Human Handoff ALWAYS takes priority (P3-B5)
  if (HUMAN_HANDOFF_PATTERNS.some((re) => re.test(norm))) {
    return { intent: 'needs_human', attrs, optionIndex: null, negated: false };
  }

  // 2) Negation & Refusal MUST run BEFORE Confirmation (fixes P3-B1: "ما اريده غالي" -> reject_order!)
  if (NEGATION_AND_REFUSAL_PATTERNS.some((re) => re.test(norm))) {
    return { intent: 'reject_order', attrs, optionIndex: null, negated: true };
  }

  // 3) Numbered option selection when previous message listed numbered choices (P3-B2)
  if (pendingOptions.length > 0) {
    const chosen = parseNumberedOptionChoice(norm, pendingOptions.length);
    if (chosen !== null) {
      return { intent: 'select_option', attrs, optionIndex: chosen, negated: false };
    }
  }

  // 4) Balance & Order status queries
  if (BALANCE_REGEX.test(norm)) {
    return { intent: 'check_balance', attrs, optionIndex: null, negated: false };
  }
  if (STATUS_REGEX.test(norm)) {
    return { intent: 'order_status', attrs, optionIndex: null, negated: false };
  }

  // 5) Explicit Confirmation (only if NOT negated)
  if (EXPLICIT_CONFIRM_PATTERNS.some((re) => re.test(norm))) {
    return { intent: 'confirm_order', attrs, optionIndex: null, negated: false };
  }

  // 6) Ambiguous / soft reply ("طيب", "تمام", "اوك", "حلو") -> NEVER add order blindly, ask clarifying question!
  if (hasQuotedItem && (AMBIGUOUS_SOFT_REPLIES.has(norm) || (norm.length <= 18 && /^(?:طيب|تمام|اوك|اوكي|ماشي|زين|حلو|جميل|ايوه|نعم)/.test(norm)))) {
    return { intent: 'ambiguous_confirm', attrs, optionIndex: null, negated: false };
  }

  // 7) Price inquiry phrasing
  if (/(?:بكم|كم سعر|كم قيمه|سعره|سعرها|بكام|كم يكلف|شوفي لي|ابغي سعر|ابي سعر|عندكم|متوفر)/.test(norm)) {
    return { intent: 'price_inquiry', attrs, optionIndex: null, negated: false };
  }

  return { intent: 'general_chat', attrs, optionIndex: null, negated: false };
}

export function buildNumberedOptionsReplyAr(candidates = [], settings = {}, formatDualPriceFn) {
  const storeName = settings?.store_name || 'متجري الذكي';
  const lines = [
    `أهلاً بكِ يا غالية في *${storeName}* 🌸`,
    `وجدنا أكثر من منتج مطابق لطلبك — أي واحد تقصدين؟ (ردي بالرقم فقط):`,
    `────────────────────`,
  ];
  candidates.forEach((c, idx) => {
    const priceLabel =
      Number(c.sell_sar) > 0 && Number(c.sell_yer) > 0
        ? formatDualPriceFn(c.sell_sar, c.sell_yer, settings)
        : 'يُحدد السعر عند التأكيد';
    lines.push(`${idx + 1}. *${c.title}* — ${priceLabel}`);
  });
  lines.push(`────────────────────`);
  lines.push(`أرسلي الرقم (مثلاً *1* أو *2*) لأعطيكِ تفاصيله أو أضيفه لسلتك ✨`);
  return lines.join('\n');
}

export function buildHumanHandoffReplyAr(settings = {}) {
  const storeName = settings?.store_name || 'متجري الذكي';
  return `أبشري يا غالية 🌸 تم تحويل محادثتك مباشرة إلى صاحبة *${storeName}*، وأوقفنا الرد الآلي هنا لترد عليكِ بنفسها في أقرب وقت ✨`;
}

export function buildRejectionReplyAr(settings = {}) {
  const storeName = settings?.store_name || 'متجري الذكي';
  return `ولا يهمك يا غالية 🌸 ما أضفنا أي شيء لسلتك. إذا حابة نبحث لكِ عن خيار آخر بسعر أنسب في *${storeName}* أرسلي لنا الصورة أو الطلب في أي وقت ✨`;
}

export function buildAmbiguousConfirmReplyAr(quotedItem, settings = {}) {
  const title = quotedItem?.title ? ` (*${quotedItem.title}*)` : '';
  return `حابة تتأكدي قبل الإضافة يا غالية 🌸\nهل تريدين اعتماد هذا المنتج${title} وإضافته فعلياً إلى سلتك؟\nردي بـ *«اعتمدي»* مع المقاس واللون لإضافته، أو *«لا»* إذا ما ناسبك ✨`;
}
