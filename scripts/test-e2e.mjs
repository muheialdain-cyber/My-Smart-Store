import assert from 'node:assert/strict';

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3456';

async function api(path, options = {}) {
  const isJson = options.body && !(options.body instanceof FormData);
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      ...(isJson ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function run() {
  console.log('Running My Smart Store E2E API verification against', BASE);

  // 1. Dashboard & WhatsApp status
  const dash = await api('/api/dashboard');
  assert.equal(dash.status, 200, 'dashboard should return 200');
  assert.ok(dash.data.whatsapp, 'dashboard should contain whatsapp status');
  assert.ok(Array.isArray(dash.data.whatsapp.lanUrls), 'whatsapp status should include lanUrls');

  // 2. Pairing code validation
  const badPair = await api('/api/whatsapp/pairing-code', {
    method: 'POST',
    body: JSON.stringify({ phone: '123' }),
  });
  assert.equal(badPair.status, 400, 'short phone should fail validation with 400');

  // 3. SHEIN Red Price calculation (SAR + YER)
  const shein = await api('/api/shein/lookup', {
    method: 'POST',
    body: JSON.stringify({ manualRedPrice: 100, sourceCurrency: 'SAR', quantity: 2 }),
  });
  assert.equal(shein.status, 200, 'shein lookup should return 200');
  assert.ok(shein.data.pricing.unit_sell_sar > 100, 'unit_sell_sar should include commission + shipping');
  assert.ok(shein.data.pricing.total_sell_yer > 0, 'total_sell_yer should be calculated in YER');

  // 4. Create test customer, add catalog item, simulate Arabic size + confirmation flow
  const testPhone = `967799${String(Date.now()).slice(-6)}`;
  const custRes = await api('/api/customers', {
    method: 'POST',
    body: JSON.stringify({ name: 'اختبار آلي', phone: testPhone, city: 'صنعاء' }),
  });
  assert.equal(custRes.status, 200, 'customer creation should succeed');
  const custId = custRes.data.id;

  // 5. Add SHEIN item to customer cart
  const itemRes = await api('/api/order-items', {
    method: 'POST',
    body: JSON.stringify({
      customer_id: custId,
      source_type: 'shein',
      title: 'فستان اختبار مقاس لارج',
      sku: 'sz999999999',
      size: 'L',
      color: 'أسود',
      quantity: 1,
      red_price_sar: 80,
      source_currency: 'SAR',
    }),
  });
  assert.equal(itemRes.status, 200, 'order item creation should succeed');
  const itemId = itemRes.data.item.id;

  // 6. Record YER deposit & verify remaining balance decreases
  const payRes = await api(`/api/customers/${custId}/payments`, {
    method: 'POST',
    body: JSON.stringify({ amount: 10000, currency: 'YER', method: 'كريمي', note: 'عربون اختبار' }),
  });
  assert.equal(payRes.status, 200, 'payment recording should succeed');
  assert.ok(payRes.data.totals.paid_yer >= 10000, 'paid_yer should reflect deposit');
  assert.ok(payRes.data.totals.remaining_yer < payRes.data.totals.total_yer, 'remaining_yer should decrease');

  // 7. Sorter lookup by SKU & mark sorted
  const sortLookup = await api('/api/sorter/lookup?q=sz999999999');
  assert.equal(sortLookup.status, 200, 'sorter lookup should succeed');
  assert.ok(sortLookup.data.matches.some((m) => m.id === itemId), 'sorter should find test item by SKU');

  const markSorted = await api(`/api/sorter/mark-sorted/${itemId}`, {
    method: 'POST',
    body: JSON.stringify({ notifyCustomer: false }),
  });
  assert.equal(markSorted.status, 200, 'mark-sorted should succeed');
  assert.equal(markSorted.data.item.status, 'sorted', 'item status should become sorted');

  // 8. Phase A: Import exported WhatsApp chat (.txt), search archive, and check archive stats
  const sampleTxt = [
    '28/12/2026, 10:15 م - أم سارة: السلام عليكم بكم طقم القدور؟',
    '28/12/2026, 10:17 م - متجري: أهلاً بكِ السعر 140 ريال سعودي',
    '28/12/2026, 10:18 م - أم سارة: تمام احجزي واحد لو سمحتي',
  ].join('\n');

  const importPreview = await api('/api/chats/import', {
    method: 'POST',
    body: JSON.stringify({ rawText: sampleTxt, ownerName: 'متجري', previewOnly: true }),
  });
  assert.equal(importPreview.status, 200, 'import preview should succeed');
  assert.equal(importPreview.data.totalCount, 3, 'should detect 3 messages');

  const importRes = await api('/api/chats/import', {
    method: 'POST',
    body: JSON.stringify({ rawText: sampleTxt, ownerName: 'متجري', name: 'أم سارة أرشيف', phone: '967771234000' }),
  });
  assert.equal(importRes.status, 200, 'chat import should succeed');
  assert.equal(importRes.data.importedCount, 3, 'should import 3 messages');

  const searchChats = await api('/api/chats?q=' + encodeURIComponent('القدور'));
  assert.equal(searchChats.status, 200, 'chat search should succeed');
  assert.ok(searchChats.data.some((c) => c.phone === '967771234000'), 'search by message body should find imported chat');

  const archiveStats = await api('/api/archive/stats');
  assert.equal(archiveStats.status, 200, 'archive stats should succeed');
  assert.ok(archiveStats.data.totalMessages >= 3, 'archive stats should count imported messages');
  assert.ok(archiveStats.data.historyCount >= 3, 'archive stats should count history messages');

  // 9. Clean up test data so store stays spotless
  await api(`/api/order-items/${itemId}`, { method: 'DELETE' });
  await api('/api/store/reset', { method: 'POST' });

  console.log('ALL E2E API TESTS PASSED ✓');
}

run().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
