export type ContactType = 'customer' | 'supplier' | 'other';

const SUPPLIER_NAME_RE = /(مؤسسة|شركة|جملة|للتجارة|استيراد|مستودع|تجارة|معرض|تجهيزات|للتوزيع|مكتب شحن)/i;
const SUPPLIER_TEXT_RE =
  /(سعر الجملة|أسعار الجملة|اسعار الجملة|بالجملة|درزن|كرتون|كراتين|وصلت بضاعة|وصلتنا تشكيلة|بضاعة جديدة|متوفر كمية|سعر التاجر|عرض للتجار|فاتورة المورد|حساب التاجر|تصفية مخزون|متوفر لدينا كميات|شحن من المستودع)/gi;
const PRICE_LINE_RE = /(\d+(?:\.\d{1,2})?)\s*(?:ر\.?س|ريال|sar|ر\.?ي|yer)/gi;

const OTHER_TEXT_RE =
  /(رمز التحقق|كود التحقق|كود التفعيل|\bOTP\b|verification code|لا تشارك الرمز|إشعار خصم|إشعار إيداع|تم إيداع مبلغ|رصيدك الحالي|مندوب التوصيل|بوليصة الشحن|رقم التتبع|وصلت الشحنة للمكتب)/gi;
const PERSONAL_TEXT_RE = /(يا أمي|يا أبي|أبوي|يا خالة|يا عمة|الغداء|العشاء|في البيت|الله يعطيك العافية يا بنتي|كيف حالكم)/gi;

const CUSTOMER_TEXT_RE =
  /(بكم|كم سعر|كم السعر|السعر الأحمر|أبغى|ابغى|ابي|مقاس|سمول|ميديم|لارج|فري سايز|اعتمد|أعتمد|اضيفي|أضيفي|احجزي|سجلي|سلت|حسابي|كم المتبقي|كم الباقي|عربون|فاتورتي|متى توصل|وين طلبي)/gi;
const SHEIN_HINT_RE = /(shein\.|(?:\bs[a-z]\d{9,18}\b))/i;

export function classifyContactFromContent(opts: {
  text?: string;
  contactName?: string;
  phone?: string;
  mediaType?: string;
  knownSupplierPhones?: string[];
  aiSuggestedType?: string;
}): { contactType: ContactType; reason: string } {
  const cleanPhone = String(opts.phone || '').replace(/\D+/g, '');
  const known = opts.knownSupplierPhones || [];
  if (cleanPhone && known.some((sp) => sp && cleanPhone.endsWith(sp.replace(/\D+/g, '').slice(-8)))) {
    return { contactType: 'supplier', reason: 'matched_catalog_supplier_phone' };
  }

  const t = String(opts.text || '').trim();
  const n = String(opts.contactName || '').trim();

  let supplierScore = 0;
  let otherScore = 0;
  let customerScore = 0;

  if (SUPPLIER_NAME_RE.test(n)) supplierScore += 3;
  const supMatches = t.match(SUPPLIER_TEXT_RE);
  if (supMatches) supplierScore += supMatches.length * 3;

  const priceMatches = t.match(PRICE_LINE_RE);
  if (priceMatches && priceMatches.length >= 2 && !/(كم سعر|بكم|حسابي|المتبقي)/.test(t)) {
    supplierScore += 3;
  }

  const otherMatches = t.match(OTHER_TEXT_RE);
  if (otherMatches) otherScore += otherMatches.length * 4;
  const personalMatches = t.match(PERSONAL_TEXT_RE);
  if (personalMatches) otherScore += personalMatches.length * 2;

  if (SHEIN_HINT_RE.test(t)) customerScore += 5;
  const custMatches = t.match(CUSTOMER_TEXT_RE);
  if (custMatches) customerScore += custMatches.length * 3;
  if (opts.mediaType === 'image' && supplierScore === 0 && otherScore === 0) customerScore += 2;

  if (supplierScore >= 3 && supplierScore > customerScore) {
    return { contactType: 'supplier', reason: 'supplier_keywords' };
  }
  if (otherScore >= 3 && otherScore > customerScore && otherScore >= supplierScore) {
    return { contactType: 'other', reason: 'other_keywords' };
  }
  if (opts.aiSuggestedType === 'supplier' || opts.aiSuggestedType === 'other') {
    if (customerScore < 3) {
      return { contactType: opts.aiSuggestedType, reason: 'gemini_ai' };
    }
  }
  return { contactType: 'customer', reason: customerScore > 0 ? 'customer_keywords' : 'default_customer' };
}
