/**
 * Phase 3 Automated Verification & TDD Suite (Accounting, Bot NLU 55+ Dialect Messages, Orders, Audit Logs, PNG Invoice, Server/Phone Parity)
 * Run: npm run test:phase3
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  calculateSheinPricing,
  computeCustomerTotals,
  computeBatchMetrics,
  computeDashboardFinancials,
  formatDualPrice,
  isValidConfirmedPrice,
  buildQuoteReplyAr,
  buildInvoiceTextAr,
  buildOrderStatusReplyAr,
  buildFinancialReports,
} from '../shared/accounting.mjs';

import {
  normalizeArabicText,
  detectCustomerIntent,
  matchCatalogSmart,
  parseNumberedOptionChoice,
  buildNumberedOptionsReplyAr,
} from '../shared/botNlu.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error('   ', err?.stack || err);
    process.exitCode = 1;
    throw err;
  }
}

// 1x1 transparent PNG base64 for real PNG invoice test
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main() {
  console.log('\n=== Phase 3 Verification Suite ===\n');

  // ---------------------------------------------------------------------------
  // 1. Accounting Unit & Edge-Case Tests (P3-A1..P3-A5)
  // ---------------------------------------------------------------------------
  await test('P3-A2: Dual-currency rounding settlement leaves 0.00 SAR when full YER is paid', () => {
    const settings = { sar_to_yer_rate: '530', round_yer_to: '100', include_shipping_in_profit: '0' };
    // Item 58.95 SAR * 530 = 31243.5 -> rounded to nearest 100 YER = 31200 YER
    const items = [
      {
        id: 1,
        status: 'confirmed',
        quantity: 1,
        unit_sell_sar: 58.95,
        total_sell_sar: 58.95,
        unit_sell_yer: 31200,
        total_sell_yer: 31200,
        exchange_rate_used: 530,
      },
    ];
    const payments = [
      {
        id: 1,
        currency: 'YER',
        original_amount: 31200,
        amount_yer: 31200,
        amount_sar: Number((31200 / 530).toFixed(2)), // 58.87 SAR (0.08 SAR rounding diff)
        exchange_rate_used: 530,
      },
    ];
    const totals = computeCustomerTotals(items, payments, settings);
    assert.equal(totals.remaining_yer, 0, 'Remaining YER must be 0');
    assert.equal(totals.remaining_sar, 0, 'Remaining SAR must settle to 0 (no 0.03/0.08 phantom balance)');
  });

  await test('P3-A1 & P3-A4: Quoted/cancelled excluded from totals; rate change preserves confirmed YER', () => {
    const settingsRate530 = { sar_to_yer_rate: '530', round_yer_to: '100' };
    const settingsRate600 = { sar_to_yer_rate: '600', round_yer_to: '100' };
    const p = calculateSheinPricing(100, settingsRate530, 'SAR');
    const items = [
      {
        id: 1,
        status: 'confirmed',
        quantity: 1,
        unit_sell_sar: p.unit_sell_sar,
        total_sell_sar: p.unit_sell_sar,
        unit_sell_yer: p.unit_sell_yer,
        total_sell_yer: p.unit_sell_yer,
        exchange_rate_used: 530,
      },
      {
        id: 2,
        status: 'quoted',
        quantity: 1,
        unit_sell_sar: 200,
        total_sell_sar: 200,
        unit_sell_yer: 106000,
        total_sell_yer: 106000,
      },
      {
        id: 3,
        status: 'cancelled',
        quantity: 1,
        unit_sell_sar: 90,
        total_sell_sar: 90,
        unit_sell_yer: 47700,
        total_sell_yer: 47700,
      },
    ];
    const beforeRateChange = computeCustomerTotals(items, [], settingsRate530);
    const afterRateChange = computeCustomerTotals(items, [], settingsRate600);
    assert.equal(beforeRateChange.confirmed_count, 1);
    assert.equal(beforeRateChange.total_yer, p.unit_sell_yer);
    assert.equal(afterRateChange.total_yer, p.unit_sell_yer, 'Confirmed YER total must NOT change when rate changes');
  });

  await test('P3-A3: Dashboard profit strictly equals sum of Batch profits (shipping excluded vs included)', () => {
    const items = [
      {
        id: 1,
        batch_id: 10,
        status: 'confirmed',
        quantity: 2,
        unit_cost_sar: 50,
        commission_sar: 10,
        shipping_sar: 8,
        unit_sell_sar: 68,
        total_sell_sar: 136,
        total_sell_yer: 72000,
      },
      {
        id: 2,
        batch_id: 10,
        status: 'quoted', // MUST NOT count!
        quantity: 5,
        unit_cost_sar: 100,
        commission_sar: 20,
        shipping_sar: 10,
        unit_sell_sar: 130,
        total_sell_sar: 650,
        total_sell_yer: 344500,
      },
    ];
    const batches = [{ id: 10, name: 'دفعة #1', coupon_discount_sar: 15, extra_shipping_sar: 5 }];

    // Default: shipping excluded from profit
    const sExcl = { sar_to_yer_rate: '530', include_shipping_in_profit: '0' };
    const bExcl = computeBatchMetrics(batches[0], items, sExcl);
    const dExcl = computeDashboardFinancials(items, [], batches, sExcl);
    // Profit = (2*10 commission) + 15 coupon - 5 extra_shipping = 30 SAR; shipping collected = 16 SAR separate
    assert.equal(bExcl.totalShippingCollectedSar, 16);
    assert.equal(bExcl.netProfitSar, 30);
    assert.equal(dExcl.totalProfitSar, bExcl.netProfitSar, 'Dashboard profit must equal Batch profit');
    assert.equal(dExcl.totalShippingCollectedSar, 16);

    // Optional setting: shipping included in profit
    const sIncl = { sar_to_yer_rate: '530', include_shipping_in_profit: '1' };
    const bIncl = computeBatchMetrics(batches[0], items, sIncl);
    const dIncl = computeDashboardFinancials(items, [], batches, sIncl);
    // Profit = (136 - 100) + 15 - 5 = 46 SAR
    assert.equal(bIncl.netProfitSar, 46);
    assert.equal(dIncl.totalProfitSar, bIncl.netProfitSar, 'Dashboard profit must equal Batch profit when shipping included');
  });

  await test('P3-A5 & P3-B3: Display currency (SAR/YER/BOTH), store_name, and zero-price guard', () => {
    assert.equal(isValidConfirmedPrice(0, 0), false);
    assert.equal(isValidConfirmedPrice(50, 26500), true);
    const sSar = { store_name: 'بوتيك الأناقة', default_display_currency: 'SAR' };
    const sYer = { store_name: 'بوتيك الأناقة', default_display_currency: 'YER' };
    const sBoth = { store_name: 'بوتيك الأناقة', default_display_currency: 'BOTH' };
    assert.equal(formatDualPrice(50, 26500, sSar), '50 ر.س');
    assert.equal(formatDualPrice(50, 26500, sYer), '26,500 ر.ي');
    assert.ok(formatDualPrice(50, 26500, sBoth).includes('50 ر.س') && formatDualPrice(50, 26500, sBoth).includes('26,500 ر.ي'));

    const zeroReply = buildQuoteReplyAr({
      title: 'فستان سهرة',
      pricing: { unit_sell_sar: 0, unit_sell_yer: 0, total_sell_sar: 0, total_sell_yer: 0, quantity: 1 },
      settings: sBoth,
    });
    assert.ok(!zeroReply.includes('0 ر.س'), 'Zero-price quote must NEVER show 0 SAR');
    assert.ok(zeroReply.includes('بوتيك الأناقة'), 'Quote reply must include custom store_name');

    const invText = buildInvoiceTextAr(
      {
        name: 'سلمى',
        bag_number: 7,
        items: [{ status: 'confirmed', title: 'شنطة جلد', quantity: 1, total_sell_sar: 80, total_sell_yer: 42400 }],
        totals: { total_sar: 80, total_yer: 42400, paid_sar: 0, paid_yer: 0, remaining_sar: 80, remaining_yer: 42400 },
      },
      sYer
    );
    assert.ok(invText.includes('بوتيك الأناقة'), 'Invoice text must include custom store_name');
    assert.ok(invText.includes('42,400 ر.ي') && !invText.includes('80 ر.س'), 'YER-only invoice must omit SAR');
  });

  // ---------------------------------------------------------------------------
  // 2. 55+ Yemeni & Saudi Dialect Bot NLU Tests (P3-B1..P3-B6)
  // ---------------------------------------------------------------------------
  await test('P3-B1..P3-B6: 55+ Yemeni & Saudi dialect messages NLU accuracy suite', () => {
    const cases = [
      // --- Negations & Refusals (MUST return reject_order, NEVER confirm_order!) ---
      { text: 'ما اريده غالي', expect: 'reject_order' },
      { text: 'مو حلو علي', expect: 'reject_order' },
      { text: 'مش مناسب السعر', expect: 'reject_order' },
      { text: 'مب زين هذا', expect: 'reject_order' },
      { text: 'لا تضيفينه للسلة', expect: 'reject_order' },
      { text: 'كنسلي هذا الطلب لو سمحتي', expect: 'reject_order' },
      { text: 'الغي القطعة خلاص', expect: 'reject_order' },
      { text: 'بطلت ما ابغاه', expect: 'reject_order' },
      { text: 'لا شكرا غالي شوي', expect: 'reject_order' },
      { text: 'بفكر وارد لك بعدين', expect: 'reject_order' },
      { text: 'مو الحين خليها لبعدين', expect: 'reject_order' },
      { text: 'ما ابغى هذي القطعة', expect: 'reject_order' },
      { text: 'لا ما ابيه', expect: 'reject_order' },
      { text: 'بدون هذي القطعة', expect: 'reject_order' },
      { text: 'غيرت رأيي لا تعتمدينه', expect: 'reject_order' },
      { text: 'غالي واجد والله ما اريده', expect: 'reject_order' },

      // --- Ambiguous Confirmations (MUST return ambiguous_confirm, NEVER auto-add!) ---
      { text: 'طيب', expect: 'ambiguous_confirm' },
      { text: 'تمام', expect: 'ambiguous_confirm' },
      { text: 'اوك', expect: 'ambiguous_confirm' },
      { text: 'اوكي', expect: 'ambiguous_confirm' },
      { text: 'ماشي', expect: 'ambiguous_confirm' },
      { text: 'حلو', expect: 'ambiguous_confirm' },
      { text: 'ايوه', expect: 'ambiguous_confirm' },
      { text: 'زين', expect: 'ambiguous_confirm' },
      { text: 'جميل جداً', expect: 'ambiguous_confirm' },

      // --- Explicit Confirmations (with sizes, colors, quantities, Yemeni/Saudi phrasing) ---
      { text: 'اعتمدي مقاس M لون أسود', expect: 'confirm_order', size: 'M', qty: 1 },
      { text: 'ضيفيه للسلة حبتين مقاس L', expect: 'confirm_order', size: 'L', qty: 2 },
      { text: 'سجلي لي مقاس لارج لون بيج', expect: 'confirm_order', size: 'لارج' },
      { text: 'اطلبيه لي مقاس S', expect: 'confirm_order', size: 'S' },
      { text: 'احجزيه لون أبيض مقاس XL', expect: 'confirm_order', size: 'XL' },
      { text: 'خذيه لي مقاس 38', expect: 'confirm_order', size: '38' },
      { text: 'تمام اعتمديه للسلة', expect: 'confirm_order' },
      { text: 'ابغاه ضيفيه في السلة', expect: 'confirm_order' },
      { text: 'اريده اعتمدي الطلب الآن', expect: 'confirm_order' },
      { text: 'أكدي الطلب 3 قطع مقاس M', expect: 'confirm_order', size: 'M', qty: 3 },
      { text: 'ايه ابيه اعتمدي مقاس سمول', expect: 'confirm_order', size: 'سمول' },
      { text: 'موافق اعتمدي مقاس 40', expect: 'confirm_order', size: '40' },

      // --- Human Handoff (MUST pause bot & flag needs_human!) ---
      { text: 'ابغى اكلم الموظفة ضروري', expect: 'needs_human' },
      { text: 'كلميني عندي مشكلة في الطلب', expect: 'needs_human' },
      { text: 'الطلب وصل ناقص قطعة', expect: 'needs_human' },
      { text: 'عندي شكوى على التوصيل', expect: 'needs_human' },
      { text: 'حوليني لخدمة العملاء', expect: 'needs_human' },
      { text: 'ابغى اتواصل مع صاحبة المتجر', expect: 'needs_human' },
      { text: 'القطعة وصلت مكسورة وتالفة', expect: 'needs_human' },

      // --- Order Status Inquiries ---
      { text: 'وين طلبيتي؟', expect: 'order_status' },
      { text: 'متى توصل شحنتي؟', expect: 'order_status' },
      { text: 'ايش صار بالطلب حقي؟', expect: 'order_status' },
      { text: 'فين وصل طلبي من شي ان؟', expect: 'order_status' },
      { text: 'حالة الطلب لو سمحتي', expect: 'order_status' },

      // --- Balance & Invoice Inquiries ---
      { text: 'كم حسابي الإجمالي؟', expect: 'check_balance' },
      { text: 'كم الباقي علي؟', expect: 'check_balance' },
      { text: 'ارسلي لي الفاتورة لو سمحتي', expect: 'check_balance' },
      { text: 'كم المتبقي بعد العربون؟', expect: 'check_balance' },

      // --- Numbered Option Selection (when pendingOptions present) ---
      { text: '1', expect: 'select_option', hasOptions: true, optionIdx: 0 },
      { text: 'رقم 2', expect: 'select_option', hasOptions: true, optionIdx: 1 },
      { text: 'اختار الثالث', expect: 'select_option', hasOptions: true, optionIdx: 2 },

      // --- Price Inquiries ---
      { text: 'بكم هذا الفستان؟', expect: 'price_inquiry' },
      { text: 'كم سعر الشنطة باليمني؟', expect: 'price_inquiry' },
    ];

    assert.ok(cases.length >= 55, `Expected at least 55 dialect test messages, got ${cases.length}`);

    for (const tc of cases) {
      const res = detectCustomerIntent(tc.text, {
        hasQuotedItem: true,
        pendingOptions: tc.hasOptions ? [{ id: 1 }, { id: 2 }, { id: 3 }] : [],
      });
      assert.equal(
        res.intent,
        tc.expect,
        `Message "${tc.text}" expected "${tc.expect}" but got "${res.intent}"`
      );
      if (tc.size) assert.equal(res.attrs.size, tc.size, `Size extraction mismatch for "${tc.text}"`);
      if (tc.qty) assert.equal(res.attrs.quantity, tc.qty, `Qty extraction mismatch for "${tc.text}"`);
      if (typeof tc.optionIdx === 'number') {
        assert.equal(res.optionIndex, tc.optionIdx, `Option index mismatch for "${tc.text}"`);
      }
    }
    console.log(`    (verified ${cases.length} Yemeni & Saudi dialect messages)`);
  });

  await test('P3-B2: Generic words excluded, Arabic normalization works, Fuse.js multi-match returns numbered options', () => {
    const catalog = [
      { id: 1, title: 'كريم أساس ماك', category: 'أدوات تجميل', keywords: 'كريم اساس ماك', sell_sar: 75, sell_yer: 39800, in_stock: 1 },
      { id: 2, title: 'طقم قدور جرانيت تركي', category: 'أدوات منزلية', keywords: 'قدور جرانيت مطبخ', sell_sar: 220, sell_yer: 116600, in_stock: 1 },
      { id: 3, title: 'عطر مسك الطهارة الملكي', category: 'عطور', keywords: 'عطر مسك الطهارة', sell_sar: 45, sell_yer: 23900, in_stock: 1 },
      { id: 4, title: 'عطر مسك الرمان الفرنسي', category: 'عطور', keywords: 'عطر مسك الرمان', sell_sar: 48, sell_yer: 25400, in_stock: 1 },
    ];

    // Generic words MUST NOT match!
    for (const generic of ['تجميل', 'عندكم أدوات تجميل؟', 'أدوات منزلية', 'عطور', 'ملابس', 'شنط']) {
      const m = matchCatalogSmart(generic, catalog);
      assert.equal(m.bestMatch, null, `Generic word "${generic}" MUST NOT match a specific product`);
      assert.equal(m.ambiguous, false, `Generic word "${generic}" should not trigger ambiguous list`);
    }

    // Arabic normalization (أ/ا، ة/ه، ى/ي) matches accurately
    const exactMatch = matchCatalogSmart('بكم كريم اساس ماك؟', catalog);
    assert.equal(exactMatch.bestMatch?.id, 1, 'Normalized Arabic query should match كريم أساس ماك');

    // Ambiguous close multi-match returns numbered options
    const multi = matchCatalogSmart('بكم عطر مسك؟', catalog);
    assert.equal(multi.ambiguous, true, 'Ambiguous query "عطر مسك" should return multiple options');
    assert.ok(multi.candidates.length >= 2);
    const optsReply = buildNumberedOptionsReplyAr(multi.candidates, { store_name: 'متجري الذكي', default_display_currency: 'BOTH' }, formatDualPrice);
    assert.ok(optsReply.includes('1.') && optsReply.includes('2.'), 'Numbered options reply must list 1. and 2.');
    assert.equal(parseNumberedOptionChoice('رقم 2', 2), 1);
    assert.equal(normalizeArabicText('أإآةى'), 'اااهي');
  });

  // ---------------------------------------------------------------------------
  // 3. Full Server Integration + Phone Store 100% Parity Test
  // ---------------------------------------------------------------------------
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-phase3-'));
  process.env.WASITA_DATA_DIR = tmpDir;
  process.env.WASITA_DISABLE_AUTO_CONNECT = '1';
  process.env.GEMINI_API_KEY = '';

  const { startServer } = await import('../server/index.mjs');
  const { server } = await startServer(0, '127.0.0.1');
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  async function srvFetch(endpoint, opts = {}) {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
    return json;
  }

  // Bundle demoStore.ts self-contained for direct Node parity testing with mock localStorage
  const bundlePath = path.join(tmpDir, 'demoStore.bundle.mjs');
  execFileSync(
    path.join(ROOT, 'node_modules/.bin/esbuild'),
    [
      path.join(ROOT, 'src/demoStore.ts'),
      '--bundle',
      '--platform=browser',
      '--format=esm',
      `--outfile=${bundlePath}`,
    ],
    { cwd: ROOT, stdio: 'pipe' }
  );

  // Set up clean in-memory localStorage for demoStore
  const lsMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
    clear: () => lsMap.clear(),
  };
  globalThis.window = { localStorage: globalThis.localStorage };

  const phoneStore = await import(pathToFileURL(bundlePath).href);
  async function phoneFetch(endpoint, opts = {}) {
    return phoneStore.handleDemoRequest(endpoint, opts);
  }

  try {
    await test('Server vs Phone Parity: Identical accounting, quoted protection, YER settlement, rate lock, reports & audit logs', async () => {
      async function runScenario(callApi, label) {
        await callApi('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({
            store_name: 'متجر الورد الرسمي',
            sar_to_yer_rate: '530',
            shein_commission_type: 'percent',
            shein_commission_value: '10',
            shein_shipping_per_item_sar: '6',
            round_yer_to: '100',
            include_shipping_in_profit: '0',
            default_display_currency: 'BOTH',
          }),
        });

        const cust = await callApi('/api/customers', {
          method: 'POST',
          body: JSON.stringify({ name: 'أروى', phone: '967771112233', city: 'صنعاء' }),
        });

        // 1) Quoted-only item: MUST NOT enter batch or debt
        const quotedRes = await callApi('/api/order-items', {
          method: 'POST',
          body: JSON.stringify({
            customer_id: cust.id,
            source_type: 'shein',
            title: 'فستان قيد التسعير',
            red_price_sar: 100,
            quantity: 1,
            status: 'quoted',
          }),
        });
        const quotedItem = quotedRes.item || quotedRes;
        assert.equal(quotedItem.batch_id ?? null, null, `[${label}] Quoted item must NOT have a batch_id`);

        // 2) Confirmed item: 48.14 SAR red price -> 10% comm (4.81) + 6 shipping = 58.95 SAR -> 31,200 YER
        const confirmedRes = await callApi('/api/order-items', {
          method: 'POST',
          body: JSON.stringify({
            customer_id: cust.id,
            source_type: 'shein',
            title: 'عباية شيفون',
            red_price_sar: 48.14,
            quantity: 1,
            status: 'confirmed',
          }),
        });
        const confirmedItem = confirmedRes.item || confirmedRes;
        assert.ok(confirmedItem.batch_id, `[${label}] Confirmed item must enter active batch`);

        // 3) Propagate batch status to 'ordered' -> quoted item MUST stay 'quoted'
        await callApi(`/api/batches/${confirmedItem.batch_id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'ordered', propagateStatus: true, coupon_discount_sar: 10, extra_shipping_sar: 2 }),
        });

        const allItems = await callApi('/api/order-items');
        const qAfter = allItems.find((i) => i.id === quotedItem.id);
        const cAfter = allItems.find((i) => i.id === confirmedItem.id);
        assert.equal(qAfter.status, 'quoted', `[${label}] propagateStatus must NOT promote quoted item`);
        assert.equal(cAfter.status, 'ordered', `[${label}] propagateStatus must advance confirmed item to ordered`);

        // 4) Change exchange rate 530 -> 600: confirmed item's YER must remain locked!
        const lockedYer = cAfter.total_sell_yer;
        await callApi('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ sar_to_yer_rate: '600' }),
        });

        // 5) Pay full YER amount (31,200 YER) -> remaining SAR & YER must both settle to 0!
        await callApi(`/api/customers/${cust.id}/payments`, {
          method: 'POST',
          body: JSON.stringify({ amount: lockedYer, currency: 'YER', method: 'كريمي', note: 'سداد كامل' }),
        });
        const custList = await callApi('/api/customers');
        const custAfter = custList.find((c) => c.id === cust.id);
        assert.equal(custAfter.totals.remaining_yer, 0, `[${label}] Full YER payment must leave 0 YER`);
        assert.equal(custAfter.totals.remaining_sar, 0, `[${label}] Full YER payment must leave 0 SAR`);
        assert.equal(custAfter.payments[0].original_amount, lockedYer, `[${label}] Payment must save original_amount`);

        const dash = await callApi('/api/dashboard');
        const batches = await callApi('/api/batches');
        const reports = await callApi('/api/reports');
        const audits = await callApi('/api/audit-logs');

        assert.equal(
          dash.stats.totalProfitSar,
          batches[0].metrics.netProfitSar,
          `[${label}] Dashboard profit must equal Batch profit`
        );
        assert.equal(
          dash.stats.totalShippingCollectedSar,
          batches[0].metrics.totalShippingCollectedSar,
          `[${label}] Dashboard shipping must equal Batch shipping`
        );
        assert.ok(audits.length >= 2, `[${label}] Audit logs must record batch/item/payment changes`);

        return {
          totalRevenueSar: dash.stats.totalRevenueSar,
          totalProfitSar: dash.stats.totalProfitSar,
          totalShippingCollectedSar: dash.stats.totalShippingCollectedSar,
          remainingSar: custAfter.totals.remaining_sar,
          remainingYer: custAfter.totals.remaining_yer,
          lockedYer,
          reportProfitSar: reports.summary.totalProfitSar,
        };
      }

      const srvResult = await runScenario(srvFetch, 'SERVER');
      const phoneResult = await runScenario(phoneFetch, 'PHONE');
      assert.deepEqual(phoneResult, srvResult, 'Phone store & Server financial outputs MUST match 100%!');
      console.log('    Parity snapshot:', JSON.stringify(srvResult));
    });

    await test('P3-B1, P3-B5, P3-C3: Live bot rejects negation, handles status inquiry, and triggers human handoff', async () => {
      await srvFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ bot_mode: 'auto' }),
      });
      // Send a quoted item first via API for customer 967771112233
      const custs = await srvFetch('/api/customers');
      const arwa = custs.find((c) => c.phone === '967771112233');
      assert.ok(arwa);

      // 1) Negation message "ما اريده غالي" must NOT confirm the quoted item!
      const negRes = await srvFetch('/api/whatsapp/simulate', {
        method: 'POST',
        body: JSON.stringify({ phone: arwa.phone, name: arwa.name, body: 'ما اريده غالي' }),
      });
      assert.equal(negRes.outcome.result.analysis.intent, 'reject_order');
      const itemsAfterNeg = await srvFetch('/api/order-items?status=quoted');
      assert.equal(itemsAfterNeg.length, 1, 'Quoted item must stay quoted (not confirmed) after negation');

      // 2) Order status inquiry "وين طلبيتي؟" replies with real status "تم الطلب"
      const statusRes = await srvFetch('/api/whatsapp/simulate', {
        method: 'POST',
        body: JSON.stringify({ phone: arwa.phone, name: arwa.name, body: 'وين طلبيتي؟' }),
      });
      assert.equal(statusRes.outcome.result.analysis.intent, 'order_status');
      assert.ok(statusRes.outcome.result.replyText.includes('تم الطلب'), 'Order status reply must cite real item status');

      // 3) Human handoff "ابغى اكلم الموظفة عندي مشكلة" pauses bot & sets needs_human=1
      const handoffRes = await srvFetch('/api/whatsapp/simulate', {
        method: 'POST',
        body: JSON.stringify({ phone: arwa.phone, name: arwa.name, body: 'ابغى اكلم الموظفة عندي مشكلة' }),
      });
      assert.equal(handoffRes.outcome.result.analysis.intent, 'needs_human');
      const updatedCusts = await srvFetch('/api/customers');
      const arwaUpdated = updatedCusts.find((c) => c.id === arwa.id);
      assert.equal(Number(arwaUpdated.ai_enabled), 0, 'Human handoff must disable bot for this customer');
      assert.equal(Number(arwaUpdated.needs_human), 1, 'Human handoff must flag needs_human=1');
    });

    await test('P3-C4: Real PNG invoice endpoint saves real PNG image file and returns mediaUrl & sentAsImage', async () => {
      const custs = await srvFetch('/api/customers');
      const arwa = custs.find((c) => c.phone === '967771112233');
      const invRes = await srvFetch(`/api/customers/${arwa.id}/send-invoice`, {
        method: 'POST',
        body: JSON.stringify({ imageBase64: SAMPLE_PNG_DATA_URL, imageMime: 'image/png' }),
      });
      assert.equal(invRes.sentAsImage, true, 'Invoice endpoint must mark sentAsImage=true');
      assert.ok(invRes.mediaUrl && invRes.mediaUrl.endsWith('.png'), 'Invoice endpoint must archive PNG file');
      const savedFile = path.join(tmpDir, 'uploads', path.basename(invRes.mediaUrl));
      assert.ok(fs.existsSync(savedFile), 'Saved PNG file must exist on disk');
      const bytes = fs.readFileSync(savedFile);
      assert.equal(bytes[0], 0x89, 'Saved file must start with PNG magic byte');
      assert.equal(bytes[1], 0x50, 'Saved file must be valid PNG');

      // Also verify phone store handles imageBase64 invoice cleanly
      const phoneCusts = await phoneFetch('/api/customers');
      const phoneInv = await phoneFetch(`/api/customers/${phoneCusts[0].id}/send-invoice`, {
        method: 'POST',
        body: JSON.stringify({ imageBase64: SAMPLE_PNG_DATA_URL, imageMime: 'image/png' }),
      });
      assert.equal(phoneInv.sentAsImage, true, 'Phone store invoice must also report sentAsImage=true');
    });
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nALL ${passed} PHASE 3 TESTS PASSED ✓\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Phase 3 test fatal error:', err);
  process.exit(1);
});
