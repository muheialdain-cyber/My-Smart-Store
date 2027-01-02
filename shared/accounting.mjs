/**
 * Unified Accounting, Pricing, Formatting, Order Status & Financial Reporting Engine
 * Shared identically by both Node server (`server/`) and Mobile/Web client (`src/`).
 */

export const ORDER_STAGE_ORDER = [
  'quoted',
  'confirmed',
  'ordered',
  'shipping',
  'arrived',
  'sorted',
  'delivered',
];

export const ORDER_STATUS_LABELS = {
  quoted: 'تسعير فقط',
  confirmed: 'مؤكد بالسلة',
  ordered: 'تم الطلب',
  shipping: 'في الشحن',
  arrived: 'وصلت الشحنة',
  sorted: 'تم الفرز',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
};

export function roundYer(amount, step = 100) {
  const s = Number(step || 100);
  if (s <= 1) return Math.round(Number(amount || 0));
  return Math.round(Number(amount || 0) / s) * s;
}

export function isShippingIncludedInProfit(settings = {}) {
  return String(settings?.include_shipping_in_profit || '0') === '1';
}

export function calculateSheinPricing({
  redPrice,
  originalPrice = 0,
  sourceCurrency = 'SAR',
  quantity = 1,
  settings = {},
}) {
  const sarToYer = Math.max(1, Number(settings.sar_to_yer_rate || 530));
  const usdToSar = Math.max(0.1, Number(settings.usd_to_sar_rate || 3.75));
  const commType = settings.shein_commission_type || 'percent';
  const commVal = Number(settings.shein_commission_value ?? 15);
  const shippingPerItem = Number(settings.shein_shipping_per_item_sar ?? 8);
  const roundStep = Number(settings.round_yer_to || 100);
  const includeShip = isShippingIncludedInProfit(settings);

  let redPriceSar = Number(redPrice || 0);
  let originalPriceSar = Number(originalPrice || 0);

  if (sourceCurrency === 'USD') {
    redPriceSar = redPriceSar * usdToSar;
    originalPriceSar = originalPriceSar * usdToSar;
  } else if (sourceCurrency === 'YER') {
    redPriceSar = redPriceSar / sarToYer;
    originalPriceSar = originalPriceSar / sarToYer;
  }

  const qty = Math.max(1, Number(quantity || 1));
  const commissionSar = commType === 'percent' ? (redPriceSar * commVal) / 100 : commVal;
  const unitCostSar = Number(redPriceSar.toFixed(2));
  const unitSellSar = Number((redPriceSar + commissionSar + shippingPerItem).toFixed(2));
  const unitSellYer = roundYer(unitSellSar * sarToYer, roundStep);

  const totalSellSar = Number((unitSellSar * qty).toFixed(2));
  // Lock total YER consistently from unitSellYer * qty (rounded by step)
  const totalSellYer = roundYer(totalSellSar * sarToYer, roundStep);
  const totalCostSar = Number((unitCostSar * qty).toFixed(2));
  const unitProfitSar = includeShip ? commissionSar + shippingPerItem : commissionSar;
  const netProfitSar = Number((unitProfitSar * qty).toFixed(2));
  const netProfitYer = roundYer(netProfitSar * sarToYer, roundStep);

  return {
    original_price_sar: Number(originalPriceSar.toFixed(2)),
    red_price_sar: unitCostSar,
    commission_sar: Number(commissionSar.toFixed(2)),
    shipping_sar: Number(shippingPerItem.toFixed(2)),
    unit_cost_sar: unitCostSar,
    unit_sell_sar: unitSellSar,
    unit_sell_yer: unitSellYer,
    total_sell_sar: totalSellSar,
    total_sell_yer: totalSellYer,
    total_cost_sar: totalCostSar,
    net_profit_sar: netProfitSar,
    net_profit_yer: netProfitYer,
    sar_to_yer_rate: sarToYer,
    exchange_rate_used: sarToYer,
    quantity: qty,
  };
}

/**
 * P3-A2: Store original amount, currency, and exact exchange_rate_used for every payment.
 */
export function normalizePaymentAmounts({ amount, currency = 'SAR', rate = 530 }) {
  const safeRate = Math.max(1, Number(rate || 530));
  const cur = currency === 'YER' ? 'YER' : 'SAR';
  const orig = Number(amount || 0);
  const amountSar = cur === 'SAR' ? Number(orig.toFixed(2)) : Number((orig / safeRate).toFixed(2));
  const amountYer = cur === 'YER' ? Math.round(orig) : Math.round(orig * safeRate);
  return {
    currency: cur,
    original_amount: cur === 'YER' ? Math.round(orig) : Number(orig.toFixed(2)),
    exchange_rate_used: safeRate,
    amount_sar: amountSar,
    amount_yer: amountYer,
  };
}

/**
 * P3-A3: Single unified item profit formula used identically by Dashboard, Batches, and Reports
 * across Server and Phone.
 * - Excludes `quoted` and `cancelled` items.
 * - Collected shipping is separated and excluded from net profit unless `include_shipping_in_profit === '1'`.
 */
export function computeItemProfitSar(item, settings = {}) {
  if (!item || item.status === 'quoted' || item.status === 'cancelled') return 0;
  const qty = Math.max(1, Number(item.quantity || 1));
  const includeShip = isShippingIncludedInProfit(settings);
  const sellTotal = Number(item.total_sell_sar || Number(item.unit_sell_sar || 0) * qty);
  const costTotal = Number(item.unit_cost_sar || 0) * qty;
  const shipTotal = Number(item.shipping_sar || 0) * qty;
  return Number((sellTotal - costTotal - (includeShip ? 0 : shipTotal)).toFixed(2));
}

export function computeItemShippingSar(item) {
  if (!item || item.status === 'quoted' || item.status === 'cancelled') return 0;
  const qty = Math.max(1, Number(item.quantity || 1));
  return Number((Number(item.shipping_sar || 0) * qty).toFixed(2));
}

/**
 * P3-A1, P3-A2, P3-A4:
 * - Excludes `quoted` and `cancelled` items completely.
 * - Preserves locked historical `total_sell_sar` and `total_sell_yer` of confirmed items even after rate changes.
 * - Applies clear rounding settlement so paying the full displayed YER balance settles remaining SAR to 0.00
 *   (no phantom 0.03 SAR / 0.08 SAR leftover!).
 */
export function computeCustomerTotals(items = [], payments = [], settings = {}) {
  const rate = Math.max(1, Number(settings.sar_to_yer_rate || 530));
  const roundStep = Math.max(1, Number(settings.round_yer_to || 100));

  const confirmed = (items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
  const totalSar = Number(confirmed.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0).toFixed(2));
  const totalYer = Math.round(confirmed.reduce((s, i) => s + Number(i.total_sell_yer || 0), 0));

  const paidSar = Number((payments || []).reduce((s, p) => s + Number(p.amount_sar || 0), 0).toFixed(2));
  const paidYer = Math.round((payments || []).reduce((s, p) => s + Number(p.amount_yer || 0), 0));

  let remainingSar = Number((totalSar - paidSar).toFixed(2));
  let remainingYer = Math.round(totalYer - paidYer);

  // Clear rounding settlement tolerance for dual-currency conversion:
  // If YER is settled (<= 0) and SAR gap is strictly within rounding tolerance of one rounding step (+0.10 SAR),
  // settle both currencies cleanly to 0!
  const sarRoundingTolerance = Number((roundStep / rate + 0.15).toFixed(2));
  const yerRoundingTolerance = Math.max(50, roundStep);

  const allPaymentsYer = (payments || []).length > 0 && (payments || []).every((p) => (p.currency || 'YER') === 'YER');
  const allPaymentsSar = (payments || []).length > 0 && (payments || []).every((p) => p.currency === 'SAR');

  if (confirmed.length === 0) {
    remainingSar = Math.max(0, remainingSar);
    remainingYer = Math.max(0, remainingYer);
  } else {
    if (remainingYer <= 0 && (allPaymentsYer || (remainingSar > 0 && remainingSar <= sarRoundingTolerance))) {
      remainingSar = 0;
      remainingYer = 0;
    } else if (remainingSar <= 0 && (allPaymentsSar || (remainingYer > 0 && remainingYer <= yerRoundingTolerance))) {
      remainingSar = 0;
      remainingYer = 0;
    } else {
      remainingSar = Math.max(0, remainingSar);
      remainingYer = Math.max(0, remainingYer);
    }
  }

  return {
    confirmed_count: confirmed.reduce((s, i) => s + Number(i.quantity || 1), 0),
    sorted_count: confirmed
      .filter((i) => i.status === 'sorted' || i.status === 'delivered')
      .reduce((s, i) => s + Number(i.quantity || 1), 0),
    total_sar: totalSar,
    total_yer: totalYer,
    paid_sar: paidSar,
    paid_yer: paidYer,
    remaining_sar: remainingSar,
    remaining_yer: remainingYer,
    sar_to_yer_rate: rate,
  };
}

/**
 * P3-A1 & P3-A3: Unified Batch Metrics (used identically on Server & Phone).
 * Strictly excludes `quoted` and `cancelled` items.
 */
export function computeBatchMetrics(batch, allItems = [], settings = {}) {
  const rate = Math.max(1, Number(settings.sar_to_yer_rate || 530));
  const activeItems = (allItems || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');

  const totalSellSar = Number(activeItems.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0).toFixed(2));
  const totalSellYer = Math.round(activeItems.reduce((s, i) => s + Number(i.total_sell_yer || 0), 0));
  const totalCostSar = Number(
    activeItems.reduce((s, i) => s + Number(i.unit_cost_sar || 0) * Number(i.quantity || 1), 0).toFixed(2)
  );
  const totalShippingCollectedSar = Number(
    activeItems.reduce((s, i) => s + computeItemShippingSar(i), 0).toFixed(2)
  );
  const baseProfitSar = activeItems.reduce((s, i) => s + computeItemProfitSar(i, settings), 0);
  const netProfitSar = Number(
    (baseProfitSar + Number(batch?.coupon_discount_sar || 0) - Number(batch?.extra_shipping_sar || 0)).toFixed(2)
  );

  return {
    pieces: activeItems.reduce((s, i) => s + Number(i.quantity || 1), 0),
    sortedPieces: activeItems
      .filter((i) => i.status === 'sorted' || i.status === 'delivered')
      .reduce((s, i) => s + Number(i.quantity || 1), 0),
    totalSellSar,
    totalSellYer,
    totalCostSar,
    totalShippingCollectedSar,
    netProfitSar,
    netProfitYer: Math.round(netProfitSar * rate),
  };
}

/**
 * P3-A3: Unified Dashboard Financial Metrics — guaranteed to match Batches profit identically!
 */
export function computeDashboardFinancials(items = [], payments = [], batches = [], settings = {}) {
  const rate = Math.max(1, Number(settings.sar_to_yer_rate || 530));
  const activeItems = (items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');

  const totalRevenueSar = Number(activeItems.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0).toFixed(2));
  const totalRevenueYer = Math.round(activeItems.reduce((s, i) => s + Number(i.total_sell_yer || 0), 0));
  const totalCostSar = Number(
    activeItems.reduce((s, i) => s + Number(i.unit_cost_sar || 0) * Number(i.quantity || 1), 0).toFixed(2)
  );
  const totalShippingCollectedSar = Number(
    activeItems.reduce((s, i) => s + computeItemShippingSar(i), 0).toFixed(2)
  );
  const itemsProfitSar = activeItems.reduce((s, i) => s + computeItemProfitSar(i, settings), 0);
  const batchAdjustmentsSar = (batches || []).reduce(
    (s, b) => s + Number(b.coupon_discount_sar || 0) - Number(b.extra_shipping_sar || 0),
    0
  );
  const totalProfitSar = Number((itemsProfitSar + batchAdjustmentsSar).toFixed(2));

  const totalPaidSar = Number((payments || []).reduce((s, p) => s + Number(p.amount_sar || 0), 0).toFixed(2));
  const totalPaidYer = Math.round((payments || []).reduce((s, p) => s + Number(p.amount_yer || 0), 0));

  // Sum per-customer remaining balances so rounding settlement is consistent with customer ledgers!
  const itemsByCust = new Map();
  for (const it of activeItems) {
    const arr = itemsByCust.get(it.customer_id) || [];
    arr.push(it);
    itemsByCust.set(it.customer_id, arr);
  }
  const paysByCust = new Map();
  for (const p of payments || []) {
    const arr = paysByCust.get(p.customer_id) || [];
    arr.push(p);
    paysByCust.set(p.customer_id, arr);
  }
  const allCustIds = new Set([...itemsByCust.keys(), ...paysByCust.keys()]);
  let totalRemainingSar = 0;
  let totalRemainingYer = 0;
  for (const cid of allCustIds) {
    const t = computeCustomerTotals(itemsByCust.get(cid) || [], paysByCust.get(cid) || [], settings);
    totalRemainingSar += t.remaining_sar;
    totalRemainingYer += t.remaining_yer;
  }

  return {
    totalPieces: activeItems.reduce((s, i) => s + Number(i.quantity || 1), 0),
    pendingSortCount: activeItems.filter((i) => i.status === 'arrived').length,
    totalRevenueSar,
    totalRevenueYer,
    totalCostSar,
    totalShippingCollectedSar,
    totalShippingCollectedYer: Math.round(totalShippingCollectedSar * rate),
    totalProfitSar,
    totalProfitYer: Math.round(totalProfitSar * rate),
    totalPaidSar,
    totalPaidYer,
    totalRemainingSar: Number(totalRemainingSar.toFixed(2)),
    totalRemainingYer: Math.round(totalRemainingYer),
    includeShippingInProfit: isShippingIncludedInProfit(settings),
  };
}

/**
 * P3-A5: Currency display helper honoring `default_display_currency` across all platforms.
 */
export function formatDualPrice(sar, yer, settings = {}) {
  const mode = settings?.default_display_currency || 'BOTH';
  const sarStr = `${Number(sar || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })} ر.س`;
  const yerStr = `${Math.round(Number(yer || 0)).toLocaleString('en-US')} ر.ي`;
  if (mode === 'SAR') return sarStr;
  if (mode === 'YER') return yerStr;
  return `${sarStr} (${yerStr})`;
}

/**
 * P3-B3: Never allow sending a zero or unconfirmed price!
 */
export function isValidConfirmedPrice(unitSellSar, unitSellYer) {
  return Number.isFinite(Number(unitSellSar)) && Number(unitSellSar) > 0 && Number.isFinite(Number(unitSellYer)) && Number(unitSellYer) > 0;
}

/**
 * P3-A5 & P3-B3: Unified Quote Reply honoring store_name and default_display_currency,
 * and refusing to send 0 price!
 */
export function buildQuoteReplyAr({
  title,
  sku,
  size,
  color,
  pricing,
  sourceType = 'shein',
  supplierName = 'SHEIN',
  settings = {},
}) {
  const storeName = settings?.store_name || 'متجري الذكي';
  if (!pricing || !isValidConfirmedPrice(pricing.unit_sell_sar, pricing.unit_sell_yer)) {
    return `أهلاً بكِ يا غالية في *${storeName}* 🌸\nاستلمنا طلبك بخصوص *${title || 'المنتج'}*، وجاري التأكد من السعر الدقيق حالياً وسأرد عليكِ فوراً بالتفاصيل ✨`;
  }

  const lines = [];
  lines.push(`أهلاً بكِ يا غالية في *${storeName}* 🌸`);
  lines.push(`🛍️ المنتج: ${title || 'قطعة شي إن'}`);
  if (sku) lines.push(`🔖 الكود: ${sku}`);
  if (size) lines.push(`📏 المقاس: ${size}`);
  if (color) lines.push(`🎨 اللون: ${color}`);
  if (sourceType === 'shein' && Number(pricing.red_price_sar) > 0) {
    lines.push(`❤️ السعر الأحمر بالموقع: ${pricing.red_price_sar} ر.س`);
  } else if (sourceType === 'supplier' && supplierName) {
    lines.push(`🏪 المصدر: ${supplierName}`);
  }
  lines.push(`💰 السعر النهائي شامل العمولة والشحن: *${formatDualPrice(pricing.unit_sell_sar, pricing.unit_sell_yer, settings)}*`);
  if (Number(pricing.quantity || 1) > 1) {
    lines.push(
      `📦 الإجمالي لعدد (${pricing.quantity}): *${formatDualPrice(pricing.total_sell_sar, pricing.total_sell_yer, settings)}*`
    );
  }
  lines.push(`\nإذا تحبي أضيفه لسلتك ردي بـ *«اعتمدي»* مع تحديد المقاس واللون ✨`);
  return lines.join('\n');
}

/**
 * P3-A5: Unified Invoice Text honoring store_name and default_display_currency.
 */
export function buildInvoiceTextAr(summary, settings = {}) {
  const storeName = typeof settings === 'string' ? settings : settings?.store_name || 'متجري الذكي';
  const cfg = typeof settings === 'string' ? { store_name: settings } : settings || {};
  const lines = [];
  lines.push(`🧾 *فاتورة طلباتك — ${storeName}*`);
  lines.push(`👤 الزبونة: *${summary.name}* | رقم الكيس: *#${summary.bag_number || ''}*`);
  lines.push(`────────────────────`);
  const activeItems = (summary.items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
  if (activeItems.length === 0) {
    lines.push('لا توجد طلبات مؤكدة في السلة حالياً.');
  } else {
    activeItems.forEach((it, idx) => {
      const details = [it.size && `مقاس ${it.size}`, it.color && `لون ${it.color}`, it.quantity > 1 && `×${it.quantity}`]
        .filter(Boolean)
        .join(' | ');
      lines.push(`${idx + 1}. ${it.title}${details ? ` (${details})` : ''}`);
      lines.push(`   💵 ${formatDualPrice(it.total_sell_sar, it.total_sell_yer, cfg)}`);
    });
  }
  lines.push(`────────────────────`);
  lines.push(`📊 الإجمالي الكلي: *${formatDualPrice(summary.totals?.total_sar, summary.totals?.total_yer, cfg)}*`);
  if ((summary.totals?.paid_sar || 0) > 0 || (summary.totals?.paid_yer || 0) > 0) {
    lines.push(`✅ المدفوع (العربون): ${formatDualPrice(summary.totals?.paid_sar, summary.totals?.paid_yer, cfg)}`);
  }
  lines.push(`💳 المتبقي للدفع: *${formatDualPrice(summary.totals?.remaining_sar, summary.totals?.remaining_yer, cfg)}*`);
  lines.push(`\nشكراً لتسوقكِ من *${storeName}* 🌸`);
  return lines.join('\n');
}

/**
 * P3-C3: Automatic Order Status Reply based on customer's ACTUAL stored order items & stages!
 */
export function buildOrderStatusReplyAr(summary, settings = {}) {
  const storeName = settings?.store_name || 'متجري الذكي';
  const activeItems = (summary?.items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
  if (activeItems.length === 0) {
    return `أهلاً بكِ يا ${summary?.name || 'غالية'} في *${storeName}* 🌸\nلا توجد لديكِ حالياً طلبات مؤكدة قيد التنفيذ. أرسلي صورة أو رابط أي منتج لنسعّره لكِ فوراً ✨`;
  }

  const lines = [
    `أهلاً بكِ يا ${summary.name} في *${storeName}* 🌸`,
    `📦 حالة طلباتك الحالية (كيس #${summary.bag_number || ''}):`,
    `────────────────────`,
  ];

  activeItems.forEach((it, idx) => {
    const stageLabel = ORDER_STATUS_LABELS[it.status] || it.status;
    const attrs = [it.size && `مقاس ${it.size}`, it.color && `لون ${it.color}`, it.quantity > 1 && `×${it.quantity}`]
      .filter(Boolean)
      .join(' | ');
    lines.push(`${idx + 1}. *${it.title}*${attrs ? ` (${attrs})` : ''} — الحالة: *${stageLabel}*`);
  });

  if ((summary.totals?.remaining_sar || 0) > 0 || (summary.totals?.remaining_yer || 0) > 0) {
    lines.push(`────────────────────`);
    lines.push(
      `💳 المتبقي على الحساب: *${formatDualPrice(summary.totals.remaining_sar, summary.totals.remaining_yer, settings)}*`
    );
  }
  lines.push(`\nسنبلغكِ فوراً عند أي تحديث جديد في شحنتك 💐`);
  return lines.join('\n');
}

/**
 * P3-C5: Financial Reports — Remaining per customer, Profit per batch, Profit per month, & Collected shipping.
 */
export function buildFinancialReports({ customers = [], batches = [], items = [], payments = [], settings = {} }) {
  const rate = Math.max(1, Number(settings.sar_to_yer_rate || 530));
  const includeShip = isShippingIncludedInProfit(settings);
  const activeItems = (items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');

  // 1) Customer Balances (sorted by highest remaining balance)
  const customerBalances = (customers || [])
    .filter((c) => (c.contact_type || 'customer') === 'customer')
    .map((c) => {
      const cItems = activeItems.filter((i) => i.customer_id === c.id);
      const cPays = (payments || []).filter((p) => p.customer_id === c.id);
      const totals = computeCustomerTotals(cItems, cPays, settings);
      return {
        customer_id: c.id,
        bag_number: c.bag_number,
        name: c.name,
        phone: c.phone,
        pieces: totals.confirmed_count,
        total_sar: totals.total_sar,
        total_yer: totals.total_yer,
        paid_sar: totals.paid_sar,
        paid_yer: totals.paid_yer,
        remaining_sar: totals.remaining_sar,
        remaining_yer: totals.remaining_yer,
      };
    })
    .filter((r) => r.pieces > 0 || r.paid_sar > 0 || r.remaining_sar > 0)
    .sort((a, b) => b.remaining_sar - a.remaining_sar || b.total_sar - a.total_sar);

  // 2) Profit per Batch
  const batchProfits = (batches || []).map((b) => {
    const bItems = activeItems.filter((i) => i.batch_id === b.id);
    const m = computeBatchMetrics(b, bItems, settings);
    return {
      batch_id: b.id,
      name: b.name,
      status: b.status,
      created_at: b.created_at,
      pieces: m.pieces,
      total_sell_sar: m.totalSellSar,
      total_sell_yer: m.totalSellYer,
      total_cost_sar: m.totalCostSar,
      shipping_collected_sar: m.totalShippingCollectedSar,
      coupon_discount_sar: Number(b.coupon_discount_sar || 0),
      extra_shipping_sar: Number(b.extra_shipping_sar || 0),
      net_profit_sar: m.netProfitSar,
      net_profit_yer: m.netProfitYer,
    };
  });

  // 3) Profit per Month (YYYY-MM)
  const monthMap = new Map();
  const ensureMonth = (ym) => {
    const key = ym && /^\d{4}-\d{2}/.test(ym) ? ym.slice(0, 7) : 'غير محدد';
    if (!monthMap.has(key)) {
      monthMap.set(key, {
        month: key,
        pieces: 0,
        revenue_sar: 0,
        revenue_yer: 0,
        cost_sar: 0,
        shipping_collected_sar: 0,
        coupon_discount_sar: 0,
        extra_shipping_sar: 0,
        net_profit_sar: 0,
        net_profit_yer: 0,
      });
    }
    return monthMap.get(key);
  };

  for (const it of activeItems) {
    const m = ensureMonth(it.created_at);
    const qty = Math.max(1, Number(it.quantity || 1));
    m.pieces += qty;
    m.revenue_sar += Number(it.total_sell_sar || 0);
    m.revenue_yer += Number(it.total_sell_yer || 0);
    m.cost_sar += Number(it.unit_cost_sar || 0) * qty;
    m.shipping_collected_sar += computeItemShippingSar(it);
    m.net_profit_sar += computeItemProfitSar(it, settings);
  }
  for (const b of batches || []) {
    const m = ensureMonth(b.created_at);
    const c = Number(b.coupon_discount_sar || 0);
    const ex = Number(b.extra_shipping_sar || 0);
    m.coupon_discount_sar += c;
    m.extra_shipping_sar += ex;
    m.net_profit_sar += c - ex;
  }

  const monthlyProfits = Array.from(monthMap.values())
    .map((m) => ({
      ...m,
      revenue_sar: Number(m.revenue_sar.toFixed(2)),
      revenue_yer: Math.round(m.revenue_yer),
      cost_sar: Number(m.cost_sar.toFixed(2)),
      shipping_collected_sar: Number(m.shipping_collected_sar.toFixed(2)),
      coupon_discount_sar: Number(m.coupon_discount_sar.toFixed(2)),
      extra_shipping_sar: Number(m.extra_shipping_sar.toFixed(2)),
      net_profit_sar: Number(m.net_profit_sar.toFixed(2)),
      net_profit_yer: Math.round(m.net_profit_sar * rate),
    }))
    .sort((a, b) => b.month.localeCompare(a.month));

  const summary = computeDashboardFinancials(items, payments, batches, settings);

  return {
    summary,
    includeShippingInProfit: includeShip,
    customerBalances,
    batchProfits,
    monthlyProfits,
  };
}
