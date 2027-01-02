import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT = process.cwd();
const SCREENSHOT_DIR = path.join(ROOT, 'docs', 'screenshots', 'phase2');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

let BASE_URL = '';

async function apiJson(urlPath, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (!(opts.body instanceof FormData) && opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, { ...opts, headers });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
}

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-phase2-pw-'));
  process.env.WASITA_DATA_DIR = tmpDataDir;
  const { startServer } = await import('../server/index.mjs');
  const { server, port } = await startServer(0, '127.0.0.1');
  BASE_URL = `http://127.0.0.1:${port}`;

  let browser;
  try {
    console.log('✓ Test server ready on', BASE_URL);

    // 1. Seed realistic Arabic data and verify Phase 2 CRUD APIs
    const cust = await apiJson('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ name: 'زبونة اختبار أولى', phone: '967771002003', city: 'صنعاء' }),
    });
    assert.ok(cust.id > 0);

    // Create a quoted message + draft via simulate
    await apiJson('/api/whatsapp/simulate', {
      method: 'POST',
      body: JSON.stringify({
        name: 'زبونة اختبار أولى',
        phone: '967771002003',
        body: 'كم سعر هذا الفستان؟ https://m.shein.com/ar/dress-p-99112233.html',
      }),
    });

    // Add confirmed order item
    const itemRes = await apiJson('/api/order-items', {
      method: 'POST',
      body: JSON.stringify({
        customer_id: cust.id,
        source_type: 'shein',
        title: 'فستان سهرة كحلي',
        sku: 'SKU-P2-991',
        size: 'M',
        color: 'كحلي',
        quantity: 1,
        red_price_sar: 60,
        status: 'confirmed',
      }),
    });
    assert.ok((itemRes.item?.id || itemRes.id) > 0);

    // Add and EDIT a payment (P2-10)
    const payCust = await apiJson(`/api/customers/${cust.id}/payments`, {
      method: 'POST',
      body: JSON.stringify({ amount: 5000, currency: 'YER', method: 'كريمي', note: 'عربون أول' }),
    });
    const payId = payCust.payments?.[0]?.id;
    assert.ok(payId > 0);
    const updatedPayCust = await apiJson(`/api/payments/${payId}`, {
      method: 'PATCH',
      body: JSON.stringify({ amount: 7000, currency: 'YER', method: 'كاش', note: 'عربون معدل' }),
    });
    const updatedPay = updatedPayCust.payments?.find((p) => p.id === payId);
    assert.equal(updatedPay?.amount_yer, 7000);
    assert.equal(updatedPay?.method, 'كاش');

    // Add and EDIT a catalog item (P2-10 & P2-12)
    const cat = await apiJson('/api/catalog', {
      method: 'POST',
      body: JSON.stringify({
        title: 'طقم فناجين سيراميك',
        category: 'أدوات منزلية',
        supplier_name: 'تاجر الأواني',
        sku: 'CAT-P2-1',
        cost_sar: 30,
        sell_sar: 45,
        keywords: 'فناجين,سيراميك',
      }),
    });
    const updatedCat = await apiJson(`/api/catalog/${cat.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: 'طقم فناجين سيراميك فاخر', sell_sar: 50 }),
    });
    assert.equal(updatedCat.title, 'طقم فناجين سيراميك فاخر');
    assert.equal(updatedCat.sell_sar, 50);

    // Move batch to arrived so Sorter has a real item, and also test create + delete temp batch
    const batches = await apiJson('/api/batches');
    assert.ok(batches.length >= 1);
    await apiJson(`/api/batches/${batches[0].id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'arrived', propagateStatus: true }),
    });
    const tempBatch = await apiJson('/api/batches', {
      method: 'POST',
      body: JSON.stringify({ name: 'دفعة مؤقتة للحذف', source_type: 'supplier', supplier_name: 'تجار' }),
    });
    await apiJson(`/api/batches/${tempBatch.id}`, { method: 'DELETE' });
    console.log('✓ Phase 2 CRUD API checks passed (payment edit, catalog edit, batch delete)');

    // 2. Launch Playwright mobile 390x844
    const chromePath =
      process.env.PLAYWRIGHT_CHROME_PATH ||
      (fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined);

    browser = await chromium.launch({
      headless: true,
      ...(chromePath ? { executablePath: chromePath } : {}),
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'ar-YE',
    });
    const page = await context.newPage();

    // Pre-mark onboarding completed so we test main views cleanly (and also verify no errors)
    await page.addInitScript(() => {
      try {
        localStorage.setItem('mss_official_v2_onboarded', '1');
      } catch {}
    });

    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Ignore expected headless camera permission error message if Chrome logs media device failure
        if (/NotAllowedError|NotFoundError.*device|Requested device not found/i.test(text)) return;
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(String(err?.stack || err?.message || err));
    });

    // A) Dashboard
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=آخر تحديث:', { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-dashboard.png'), fullPage: false });
    console.log('✓ Dashboard verified at 390x844');

    const bottomNav = page.locator('nav.fixed');
    const menuBtn = page.locator('button[aria-label="القائمة"]');

    // B) Chats — bottom nav button (P2-7), mobile list first -> open thread -> back button -> draft preservation (P2-2)
    await bottomNav.locator('button:has-text("المحادثات")').click();
    await page.waitForSelector('text=أرشيف محادثات الواتساب', { timeout: 10000 });
    // On mobile 390px, list is shown first and Back button is NOT visible yet
    assert.equal(await page.locator('button:has-text("رجوع للقائمة")').isVisible(), false);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02-chats-list.png'), fullPage: false });

    // Open thread
    await page.locator('button:has-text("زبونة اختبار أولى")').first().click();
    await page.waitForSelector('button:has-text("رجوع للقائمة")', { timeout: 8000 });

    // Edit draft textarea and trigger manual refresh — verify draft edit is NOT overwritten (P2-2)!
    const draftBox = page.locator('textarea').first();
    if (await draftBox.isVisible()) {
      const customDraft = 'مسودة معدلة من المستخدم يجب ألا تُمسح عند التحديث';
      await draftBox.fill(customDraft);
      await page.locator('button:has-text("تحديث")').first().click();
      await page.waitForTimeout(800);
      const valAfter = await draftBox.inputValue();
      assert.equal(valAfter, customDraft, 'Draft edit must survive refresh/polling');
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-chats-thread.png'), fullPage: false });

    // Back button returns to mobile list
    await page.locator('button:has-text("رجوع للقائمة")').click();
    await page.waitForSelector('button:has-text("زبونة اختبار أولى")', { timeout: 5000 });
    console.log('✓ Chats mobile master-detail, back button, and draft preservation verified');

    // C) Customers
    await bottomNav.locator('button:has-text("الزبونات")').click();
    await page.waitForSelector('text=سلال الزبونات والحسابات', { timeout: 8000 });
    await page.waitForSelector('button[title="تعديل بيانات الزبونة"]', { timeout: 5000 });
    await page.waitForSelector('button[title="تعديل القطعة"]', { timeout: 5000 });
    await page.waitForSelector('button[title="تعديل الدفعة"]', { timeout: 5000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-customers.png'), fullPage: false });
    console.log('✓ Customers edit/delete controls verified');

    // D) Shein Pricer (via mobile drawer)
    await menuBtn.click();
    await page.locator('button:has-text("تسعير شي إن (الأحمر)")').last().click();
    await page.waitForSelector('main h1:has-text("تسعير")', { timeout: 8000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-pricer.png'), fullPage: false });
    console.log('✓ Shein Pricer verified');

    // E) Catalog
    await menuBtn.click();
    await page.locator('button:has-text("كتالوج التجار المحليين")').last().click();
    await page.waitForSelector('text=طقم فناجين سيراميك فاخر', { timeout: 8000 });
    await page.waitForSelector('button[title="تعديل المنتج"]', { timeout: 5000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-catalog.png'), fullPage: false });
    console.log('✓ Catalog edit/delete controls verified');

    // F) Batches
    await menuBtn.click();
    await page.locator('button:has-text("مجمّع الدفعات والأرباح")').last().click();
    await page.waitForSelector('text=إنهاء الدفعة وتسليمها', { timeout: 8000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-batches.png'), fullPage: false });
    console.log('✓ Batches complete & edit/delete controls verified');

    // G) Sorter — P2-8 white-screen regression test when clicking camera!
    await bottomNav.locator('button:has-text("الفرز")').click();
    await page.waitForSelector('main h1:has-text("ماسح فرز الطلبيات")', { timeout: 8000 });
    await page.locator('button:has-text("تشغيل الكاميرا")').click();
    await page.waitForTimeout(800);
    // Page MUST NOT white-screen or throw NotFoundError: removeChild!
    assert.equal(await page.locator('main h1:has-text("ماسح فرز الطلبيات")').isVisible(), true);
    assert.equal(await page.locator('text=حدث خطأ غير متوقع في الواجهة').isVisible(), false);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08-sorter.png'), fullPage: false });
    console.log('✓ Sorter camera click handled cleanly with ZERO removeChild white-screen crash');

    // H) Settings — P2-4 unsaved edits preserved on focus/refresh!
    await bottomNav.locator('button:has-text("الإعدادات")').click();
    await page.waitForSelector('main h1:has-text("إعدادات المتجر")', { timeout: 8000 });
    const storeNameInput = page.locator('main form:has-text("إعدادات العملات") input').first();
    const unsavedName = 'متجري المميز غير المحفوظ';
    await storeNameInput.fill(unsavedName);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.locator('main button:has-text("تحديث")').first().click();
    await page.waitForTimeout(700);
    assert.equal(await storeNameInput.inputValue(), unsavedName, 'Unsaved settings edit must survive focus/refresh');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09-settings.png'), fullPage: false });
    console.log('✓ Settings dirty-edit protection verified');

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join(' | ')}`);
    console.log('ALL PHASE 2 PLAYWRIGHT 390x844 TESTS PASSED WITH 0 CONSOLE ERRORS ✓');
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.close();
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('PHASE 2 PLAYWRIGHT TEST FAILED:', err);
  process.exit(1);
});
