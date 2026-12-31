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

  // 9. Phase B: Smart Contact Classification (auto supplier/other + manual reclassify)
  const supSim = await api('/api/whatsapp/simulate', {
    method: 'POST',
    body: JSON.stringify({
      phone: '967778889900',
      name: 'مؤسسة النور للتجارة',
      body: 'وصلت بضاعة جديدة أدوات منزلية بسعر الجملة 120 ريال للدرزن',
    }),
  });
  assert.equal(supSim.status, 200, 'supplier simulate should succeed');
  assert.equal(supSim.data.customer.contact_type, 'supplier', 'wholesale message should auto-classify as supplier');
  assert.equal(supSim.data.customer.bag_number, null, 'supplier should not consume customer bag_number');
  assert.equal(supSim.data.outcome.handled, false, 'bot must NOT reply to suppliers');

  const otpSim = await api('/api/whatsapp/simulate', {
    method: 'POST',
    body: JSON.stringify({
      phone: '967775554433',
      name: 'تنبيهات البنك',
      body: 'رمز التحقق الخاص بك OTP: 482910 لا تشارك الرمز',
    }),
  });
  assert.equal(otpSim.status, 200, 'other simulate should succeed');
  assert.equal(otpSim.data.customer.contact_type, 'other', 'OTP message should auto-classify as other');

  const supChats = await api('/api/chats?type=supplier');
  assert.ok(supChats.data.some((c) => c.phone === '967778889900'), 'supplier filter should include supplier');

  const custOnly = await api('/api/customers');
  assert.ok(!custOnly.data.some((c) => c.phone === '967778889900'), 'supplier should not appear in customer carts');

  const reclass = await api(`/api/customers/${supSim.data.customer.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ contact_type: 'customer' }),
  });
  assert.equal(reclass.status, 200, 'manual reclassify should succeed');
  assert.equal(reclass.data.contact_type, 'customer');
  assert.equal(reclass.data.classification_source, 'manual');
  assert.ok(reclass.data.bag_number > 0, 'reclassifying to customer should assign bag_number');

  // 10. Phase C: Full Backup & Restore (Export -> Preview -> Reset -> Replace w/ Portable Media -> Merge Idempotency)
  const expRes = await api('/api/backup/export');
  assert.equal(expRes.status, 200, 'backup export should succeed');
  assert.equal(expRes.data.format, 'my-smart-store-backup');
  assert.ok(expRes.data.counts.customers >= 3, 'backup should include customers and suppliers');
  assert.ok(expRes.data.counts.messages >= 2, 'backup should include archived messages');
  assert.ok(expRes.data.data.order_items.length >= 1, 'backup should include order items');

  // Inject portable Android-style media entry to test cross-device restore -> /uploads/...
  const augmentedBackup = JSON.parse(JSON.stringify(expRes.data));
  const firstCustomerId = augmentedBackup.data.customers[0].id;
  augmentedBackup.data.messages.push({
    id: 999001,
    customer_id: firstCustomerId,
    direction: 'in',
    body: 'صورة محمولة من الهاتف',
    media_url: 'http://127.0.0.1:18456/wa/media/e2e_phasec_pic.jpg',
    media_type: 'image',
    media_name: 'e2e_phasec_pic.jpg',
    media_mime: 'image/jpeg',
    wa_msg_id: 'PORTABLE_MEDIA_1',
    status: 'received',
    created_at: '2026-12-31 12:00:00',
  });
  augmentedBackup.mediaFiles = [
    ...(augmentedBackup.mediaFiles || []),
    {
      filename: 'e2e_phasec_pic.jpg',
      mime: 'image/jpeg',
      base64: 'data:image/jpeg;base64,aGVsbG8td2FFbmdpbmU=',
    },
  ];

  const prevRes = await api('/api/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ backup: augmentedBackup, previewOnly: true }),
  });
  assert.equal(prevRes.status, 200, 'backup preview should succeed');
  assert.equal(prevRes.data.counts.mediaFiles >= 1, true, 'preview should count mediaFiles');

  await api('/api/store/reset', { method: 'POST' });
  const afterResetDash = await api('/api/dashboard');
  assert.equal(afterResetDash.data.stats.customersCount, 0, 'store reset should clear customers');

  const repRes = await api('/api/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ backup: augmentedBackup, mode: 'replace', restoreSettings: true }),
  });
  assert.equal(repRes.status, 200, 'replace restore should succeed');
  assert.ok(repRes.data.stats.mediaRestored >= 1, 'mediaFiles should be written to uploads');

  const restoredMediaResp = await fetch(`${BASE}/uploads/e2e_phasec_pic.jpg`);
  assert.equal(restoredMediaResp.status, 200, 'restored portable media should be served at /uploads/');
  assert.equal(await restoredMediaResp.text(), 'hello-waEngine', 'restored media bytes must match');

  const restoredThread = await api(`/api/chats/${firstCustomerId}/messages`);
  assert.ok(
    restoredThread.data.messages.some((m) => m.wa_msg_id === 'PORTABLE_MEDIA_1' && m.media_url === '/uploads/e2e_phasec_pic.jpg'),
    'restored message should remap Android mediaUrl to /uploads/'
  );

  // Merge same backup again and verify deduplication
  const countBeforeMerge = (await api('/api/archive/stats')).data.totalMessages;
  const mergeRes = await api('/api/backup/restore', {
    method: 'POST',
    body: JSON.stringify({ backup: augmentedBackup, mode: 'merge', restoreSettings: false }),
  });
  assert.equal(mergeRes.status, 200, 'merge restore should succeed');
  const countAfterMerge = (await api('/api/archive/stats')).data.totalMessages;
  assert.equal(countAfterMerge, countBeforeMerge, 'merge restore must deduplicate existing messages');

  // 11. Phase D: Image Analysis, Arabic Catalog Normalization, SHEIN Search URL & 1-Click Catalog Pricing
  const catAdd = await api('/api/catalog', {
    method: 'POST',
    body: JSON.stringify({
      title: 'قطاعة خضار كهربائية ذكية',
      category: 'أدوات منزلية',
      supplier_name: 'مؤسسة الهدايا التجارية',
      cost_sar: 25,
      sell_sar: 40,
      keywords: 'قطاعة مفرمة مطبخ خضار',
    }),
  });
  assert.equal(catAdd.status, 200, 'catalog add for Phase D should succeed');

  const analyzeRes = await api('/api/ai/analyze-image', {
    method: 'POST',
    body: JSON.stringify({ text: 'قطاعة خضار كهربائية ذكيه' }),
  });
  assert.equal(analyzeRes.status, 200, '/api/ai/analyze-image should succeed');
  assert.equal(analyzeRes.data.ok, true);
  assert.equal(analyzeRes.data.matchedCatalog?.id, catAdd.data.id, 'normalized Arabic text must match catalog');
  assert.ok(analyzeRes.data.sheinSearchUrl.includes('ar.shein.com/pdsearch/'), 'sheinSearchUrl should be populated');

  const queryLookup = await api('/api/shein/lookup', {
    method: 'POST',
    body: JSON.stringify({ query: 'floral midi dress', manualRedPrice: 45, sourceCurrency: 'SAR', quantity: 1 }),
  });
  assert.equal(queryLookup.status, 200, 'lookup with query & manualRedPrice should succeed');
  assert.ok(queryLookup.data.info.searchUrl.includes('floral%20midi%20dress'), 'lookup should return encoded searchUrl');
  assert.ok(queryLookup.data.pricing.unit_sell_sar > 45, 'lookup should compute SAR price with commission & shipping');

  const quotedRes = await api('/api/order-items', {
    method: 'POST',
    body: JSON.stringify({
      customer_id: firstCustomerId,
      title: 'صورة منتج قيد التسعير',
      source_type: 'shein',
      status: 'quoted',
      red_price_sar: 0,
    }),
  });
  assert.equal(quotedRes.status, 200);

  const patchCat = await api(`/api/order-items/${quotedRes.data.item.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ catalog_item_id: catAdd.data.id, status: 'confirmed' }),
  });
  assert.equal(patchCat.status, 200, 'PATCH order-item with catalog_item_id should succeed');
  assert.equal(patchCat.data.source_type, 'supplier');
  assert.equal(patchCat.data.unit_sell_sar, 40);
  assert.equal(patchCat.data.status, 'confirmed');
  assert.ok(patchCat.data.batch_id > 0, 'confirming catalog item should assign supplier batch');

  // 12. Clean up test data so store stays spotless
  await api(`/api/order-items/${itemId}`, { method: 'DELETE' });
  await api('/api/store/reset', { method: 'POST' });

  console.log('ALL E2E API TESTS PASSED ✓');
}

run().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
