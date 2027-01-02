import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-phase1-test-'));
process.env.WASITA_DATA_DIR = path.join(TMP_ROOT, 'server-data');
process.env.WASITA_NO_AUTO_WA = '1';

const failures = [];
async function check(id, title, fn) {
  try {
    await fn();
    console.log(`  ✅ [${id}] ${title}`);
  } catch (err) {
    console.error(`  ❌ [${id}] ${title} -> ${err.message}`);
    failures.push({ id, title, error: err.message });
  }
}

async function bundleTsModule(entryRelPath, outName) {
  const cacheDir = path.join(process.cwd(), 'node_modules', '.cache', 'mss-test-bundles');
  fs.mkdirSync(cacheDir, { recursive: true });
  const outfile = path.join(cacheDir, outName);
  await esbuild.build({
    entryPoints: [path.resolve(process.cwd(), entryRelPath)],
    outfile,
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: 'inline',
    logLevel: 'silent',
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

class MemoryStorage {
  constructor() {
    this.map = new Map();
    this.failWrites = false;
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (this.failWrites) {
      const err = new Error('QuotaExceededError: storage full');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    this.map.clear();
  }
}

function makeFakeBaileysSocket() {
  const listeners = new Map();
  return {
    authState: { creds: { registered: true } },
    user: { id: '967770001122:1@s.whatsapp.net', name: 'متجري الذكي' },
    ended: false,
    loggedOut: false,
    ev: {
      on(event, cb) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(cb);
      },
      async emit(event, payload) {
        for (const cb of listeners.get(event) || []) {
          await cb(payload);
        }
      },
    },
    async sendPresenceUpdate() {},
    async sendMessage(_jid, content) {
      return { key: { id: `WA_SENT_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` }, message: content };
    },
    async logout() {
      this.loggedOut = true;
    },
    end() {
      this.ended = true;
    },
  };
}

async function run() {
  console.log('=== Running Phase 1 TDD Verification Suite ===');

  const { startServer } = await import('../server/index.mjs');
  const { whatsappManager } = await import('../server/whatsapp.mjs');
  const { WA_AUTH_DIR, db } = await import('../server/db.mjs');

  const { server, port } = await startServer(0, '127.0.0.1');
  const BASE = `http://127.0.0.1:${port}`;

  async function api(p, options = {}) {
    const isJson = options.body && !(options.body instanceof FormData);
    const res = await fetch(`${BASE}${p}`, {
      ...options,
      headers: {
        ...(isJson ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  }

  try {
    // 1. P1-C5: Unresolved @lid must NOT become fake phone digits
    await check('P1-C5', 'Server resolveContactIdentity keeps phone empty for unresolved @lid and maps senderPn when present', async () => {
      const unmapped = whatsappManager.resolveContactIdentity('18273645192837@lid', {}, 'ريم');
      assert.equal(unmapped.phone, '', `Expected empty phone for unresolved @lid, got "${unmapped.phone}"`);
      assert.equal(unmapped.jid, '18273645192837@lid');

      const mapped = whatsappManager.resolveContactIdentity(
        '18273645192837@lid',
        { senderPn: '967771112233@s.whatsapp.net' },
        'ريم'
      );
      assert.equal(mapped.phone, '967771112233');
    });

    // 2. P1-C1 & P1-C2: Reconnect after close (including 515) & ignore stale socket events
    await check('P1-C1/C2', 'Server reconnects after close/515 (not stuck in connecting) and ignores stale socket events', async () => {
      assert.equal(
        typeof whatsappManager.setSocketFactoryForTest,
        'function',
        'whatsappManager must support testable socket injection & single cancellable reconnect timer'
      );
      const sockets = [];
      whatsappManager.setSocketFactoryForTest(() => {
        const s = makeFakeBaileysSocket();
        sockets.push(s);
        return s;
      });

      await whatsappManager.connect({});
      assert.equal(sockets.length, 1, 'First socket created');
      const sock1 = sockets[0];

      // Simulate code 515 restartRequired disconnect right after pairing
      await sock1.ev.emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 515 } } },
      });

      // Wait 750ms for the 500ms 515 reconnect timer to fire
      await new Promise((r) => setTimeout(r, 750));
      assert.equal(sockets.length, 2, 'Reconnect timer MUST create a second socket instead of bailing out on status===connecting');

      const sock2 = sockets[1];
      await sock2.ev.emit('connection.update', { connection: 'open' });
      assert.equal(whatsappManager.getStatus().status, 'connected');

      // Now emit a late 'close' event on stale sock1 — must be completely ignored!
      await sock1.ev.emit('connection.update', {
        connection: 'close',
        lastDisconnect: { error: { output: { statusCode: 401 } } },
      });
      assert.equal(whatsappManager.getStatus().status, 'connected', 'Stale sock1 event must NOT disconnect active sock2');
      await whatsappManager.disconnect(false);
      whatsappManager.setSocketFactoryForTest(null);
    });

    // 3. P1-C4: Existing session in WA_AUTH_DIR must NOT be deleted without explicit replaceSession/clearAuth
    await check('P1-C4', 'Server preserves saved WA session unless replaceSession or clearAuth is explicitly true', async () => {
      const credsFile = path.join(WA_AUTH_DIR, 'creds.json');
      fs.writeFileSync(credsFile, JSON.stringify({ registered: true, me: { id: '967770001122@s.whatsapp.net' } }));

      const pairAttempt = await api('/api/whatsapp/pairing-code', {
        method: 'POST',
        body: JSON.stringify({ phone: '967779998877' }),
      });
      assert.equal(pairAttempt.status, 409, 'Pairing a new number when a session exists must require confirmation (409)');
      assert.equal(fs.existsSync(credsFile), true, 'Saved creds.json must NOT be deleted without replaceSession=true');
      fs.rmSync(credsFile, { force: true });
    });

    // 4. P1-D7: Duplicate customer phone returns 409 warning instead of silent overwrite
    await check('P1-D7', 'Server normalizes phone numbers and alerts (409) on duplicate customer phone instead of silent overwrite', async () => {
      const c1 = await api('/api/customers', {
        method: 'POST',
        body: JSON.stringify({ name: 'نوف الأصلية', phone: '+967 771-222-333', city: 'صنعاء' }),
      });
      assert.equal(c1.status, 200);
      assert.equal(c1.data.phone, '967771222333');

      const c2 = await api('/api/customers', {
        method: 'POST',
        body: JSON.stringify({ name: 'اسم مستبدل بالخطأ', phone: '00967771222333', city: 'عدن' }),
      });
      assert.equal(c2.status, 409, 'Adding existing phone must return 409 conflict instead of overwriting customer');

      const list = await api('/api/customers');
      const found = list.data.find((x) => x.id === c1.data.id);
      assert.equal(found.name, 'نوف الأصلية', 'Original customer name must remain intact');
      assert.equal(found.city, 'صنعاء', 'Original customer city must remain intact');
    });

    // 5. P1-E1, P1-E2, P1-E3: Honest send status, receipts, manual_pending, and retry
    await check('P1-E1..E3', 'Server records failed/manual_pending honestly when offline, supports retry, and updates receipts', async () => {
      const custs = await api('/api/customers');
      const cid = custs.data[0].id;

      // Disconnected send -> must NOT be 'sent'! Must be 'failed' (or 'manual_pending' if manualChannel requested)
      const offlineSend = await api(`/api/chats/${cid}/send`, {
        method: 'POST',
        body: JSON.stringify({ body: 'رسالة أثناء انقطاع الاتصال' }),
      });
      assert.equal(offlineSend.status, 200);
      assert.equal(offlineSend.data.delivery.delivered, false);
      assert.equal(
        offlineSend.data.message.status,
        'failed',
        `Offline message status must be "failed", got "${offlineSend.data.message.status}"`
      );

      // Manual WhatsApp launch -> must be 'manual_pending'
      const manualSend = await api(`/api/chats/${cid}/send`, {
        method: 'POST',
        body: JSON.stringify({ body: 'رسالة تفتح في واتساب يدوياً', manualLaunch: true }),
      });
      assert.equal(manualSend.data.message.status, 'manual_pending');

      // Connect fake socket, then retry the failed message -> becomes 'sent', then receipt -> 'delivered' -> 'read'
      let activeSock = null;
      whatsappManager.setSocketFactoryForTest(() => {
        activeSock = makeFakeBaileysSocket();
        return activeSock;
      });
      await whatsappManager.connect({});
      await activeSock.ev.emit('connection.update', { connection: 'open' });

      const retryRes = await api(`/api/messages/${offlineSend.data.message.id}/retry`, {
        method: 'POST',
      });
      assert.equal(retryRes.status, 200, 'Retry endpoint must exist and succeed when connected');
      assert.equal(retryRes.data.delivery.delivered, true);
      assert.equal(retryRes.data.message.status, 'sent');
      const waId = retryRes.data.message.wa_msg_id;
      assert.ok(waId, 'Retried message must store wa_msg_id');

      // Simulate Baileys delivery receipt (status=3) & read receipt (status=4)
      await activeSock.ev.emit('messages.update', [{ key: { id: waId }, update: { status: 3 } }]);
      let thread = await api(`/api/chats/${cid}/messages`);
      let target = thread.data.messages.find((m) => m.id === offlineSend.data.message.id);
      assert.equal(target.status, 'delivered', 'Receipt status 3 must update message to delivered');

      await activeSock.ev.emit('messages.update', [{ key: { id: waId }, update: { status: 4 } }]);
      thread = await api(`/api/chats/${cid}/messages`);
      target = thread.data.messages.find((m) => m.id === offlineSend.data.message.id);
      assert.equal(target.status, 'read', 'Receipt status 4 must update message to read');

      await whatsappManager.disconnect(false);
      whatsappManager.setSocketFactoryForTest(null);
    });

    // ===================== CLIENT / PHONE STORE & API TESTS =====================
    const memStorage = new MemoryStorage();
    globalThis.localStorage = memStorage;
    globalThis.window = {
      location: {
        hostname: 'localhost',
        protocol: 'http:',
        href: BASE,
      },
      Capacitor: {
        isNativePlatform: () => false,
      },
      addEventListener() {},
      removeEventListener() {},
    };

    // Seed legacy my_smart_store_v2 data BEFORE loading demoStore to test P1-D2 migration!
    const legacyData = {
      nextId: 50,
      settings: {
        store_name: 'متجري القديم',
        sar_to_yer_rate: '530',
        usd_to_sar_rate: '3.75',
        shein_commission_type: 'percent',
        shein_commission_value: '15',
        shein_shipping_per_item_sar: '8',
        round_yer_to: '100',
        default_display_currency: 'BOTH',
        bot_mode: 'auto',
        whatsapp_provider: 'baileys',
        whatsapp_cloud_token: 'SECRET_CLOUD_TOKEN_DO_NOT_EXPORT',
        whatsapp_cloud_phone_id: '',
        whatsapp_cloud_verify_token: 'verify',
        gemini_api_key: 'AIzaSySECRET_DO_NOT_EXPORT',
        gemini_model: 'gemini-2.5-flash',
        bot_greeting: 'أهلاً بكِ 🌸',
      },
      customers: [
        {
          id: 1,
          phone: '967771000111',
          jid: '967771000111@s.whatsapp.net',
          name: 'مها',
          bag_number: 1,
          city: 'صنعاء',
          notes: '',
          ai_enabled: 1,
          contact_type: 'customer',
          classification_source: 'manual',
          created_at: '2026-12-20 10:00:00',
          updated_at: '2026-12-20 10:00:00',
        },
      ],
      catalog: [],
      batches: [],
      items: [
        {
          id: 10,
          customer_id: 1,
          batch_id: null,
          source_type: 'shein',
          supplier_name: 'SHEIN',
          title: 'عباية كتان',
          sku: 'sh123',
          product_url: '',
          image_url: '',
          size: 'L',
          color: 'أسود',
          quantity: 1,
          original_price_sar: 100,
          red_price_sar: 100,
          commission_sar: 15,
          shipping_sar: 8,
          unit_cost_sar: 100,
          unit_sell_sar: 123,
          unit_sell_yer: 65200,
          total_sell_sar: 123,
          total_sell_yer: 65200,
          status: 'confirmed',
          sorted_at: null,
          notes: '',
          created_at: '2026-12-20 10:05:00',
        },
      ],
      payments: [
        {
          id: 20,
          customer_id: 1,
          amount_sar: 23,
          amount_yer: 12190,
          currency: 'SAR',
          method: 'كريمي',
          note: 'عربون',
          created_at: '2026-12-20 10:10:00',
        },
      ],
      messages: [],
    };
    memStorage.setItem('my_smart_store_v2', JSON.stringify(legacyData));

    const apiMod = await bundleTsModule('src/api.ts', 'api.bundle.mjs');
    const demoMod = await bundleTsModule('src/demoStore.ts', 'demoStore.bundle.mjs');

    // 6. P1-D8: src/api.ts must NOT flip to isStaticPreviewMode on transient network failure when connected to server
    await check('P1-D8', 'apiFetch throws clear Arabic disconnect error on network blip without switching to local empty store', async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = async () => {
        throw new TypeError('Failed to fetch');
      };
      try {
        let threw = false;
        try {
          await apiMod.apiFetch('/api/dashboard');
        } catch (err) {
          threw = true;
          assert.match(err.message, /(انقطع الاتصال|تعذر الوصول)/, `Expected Arabic connection error, got: ${err.message}`);
        }
        assert.equal(threw, true, 'apiFetch must throw when server disconnects instead of silently returning local demoStore');
        assert.equal(apiMod.isStaticPreviewMode, false, 'isStaticPreviewMode must remain false');
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    // Switch simulated environment to native Android mode for phone storage tests
    let fakeNativeSendDelayMs = 0;
    let fakeNativeSendDelivered = true;
    let nativeSendCount = 0;
    globalThis.window.location.protocol = 'capacitor:';
    globalThis.window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {
        NativeWhatsApp: {
          async ensureEngineRunning() {
            return { engineUrl: 'http://127.0.0.1:18457', engineToken: 'tok-test', ready: false, error: '' };
          },
        },
      },
    };
    if (typeof demoMod.setNativeSenderForTest === 'function') {
      demoMod.setNativeSenderForTest(async () => {
        nativeSendCount++;
        if (fakeNativeSendDelayMs > 0) {
          await new Promise((r) => setTimeout(r, fakeNativeSendDelayMs));
        }
        return {
          delivered: fakeNativeSendDelivered,
          channel: fakeNativeSendDelivered ? 'whatsmeow' : 'offline',
          msgId: fakeNativeSendDelivered ? `NATIVE_SENT_${nativeSendCount}` : '',
        };
      });
    }

    // 7. P1-D2: Legacy my_smart_store_v2 auto-migrated with verified totals AND original key preserved!
    await check('P1-D2', 'Phone store auto-migrates my_smart_store_v2 verifying counts & totals without deleting original key', async () => {
      const dash = await demoMod.handleDemoRequest('/api/dashboard');
      assert.equal(dash.stats.customersCount, 1);
      assert.equal(dash.stats.totalRevenueSar, 123);
      assert.equal(dash.stats.totalPaidSar, 23);
      assert.equal(dash.stats.totalRemainingSar, 100);
      assert.ok(memStorage.getItem('my_smart_store_v2'), 'Original my_smart_store_v2 must NOT be deleted');
    });

    // 8. P1-D6: Two customers with the exact same name ("هدى") and different @lid JIDs must NOT merge!
    await check('P1-D6', 'Two customers with same name ("هدى") and different @lid JIDs stay separate profiles', async () => {
      await demoMod.ingestIncomingPhoneMessage({
        eventType: 'message',
        msgId: 'MSG_HUDA_1',
        direction: 'in',
        name: 'هدى',
        phone: '',
        jid: '99111111111@lid',
        body: 'السلام عليكم بكم الفستان؟',
        source: 'whatsmeow',
        timestamp: Date.now(),
      });
      await demoMod.ingestIncomingPhoneMessage({
        eventType: 'message',
        msgId: 'MSG_HUDA_2',
        direction: 'in',
        name: 'هدى',
        phone: '',
        jid: '99222222222@lid',
        body: 'مرحبا اريد شنطة',
        source: 'whatsmeow',
        timestamp: Date.now() + 10,
      });
      const custs = await demoMod.handleDemoRequest('/api/customers');
      const hudas = custs.filter((c) => c.name === 'هدى');
      assert.equal(hudas.length, 2, `Expected 2 separate customers named "هدى", got ${hudas.length}`);
      assert.notEqual(hudas[0].bag_number, hudas[1].bag_number);
      assert.equal(hudas[0].phone, '', 'Unresolved @lid customer phone must be empty string, not name or LID digits');
    });

    // 9. P1-D5: Re-ingesting same msgId after app restart does NOT duplicate messages or replies
    await check('P1-D5', 'Re-ingesting already processed msgId produces zero duplicate messages or duplicate replies', async () => {
      const beforeStats = await demoMod.handleDemoRequest('/api/archive/stats');
      const beforeSends = nativeSendCount;
      const dupAdded = await demoMod.ingestIncomingPhoneMessage({
        eventType: 'message',
        msgId: 'MSG_HUDA_1',
        direction: 'in',
        name: 'هدى',
        phone: '',
        jid: '99111111111@lid',
        body: 'السلام عليكم بكم الفستان؟',
        source: 'whatsmeow',
        timestamp: Date.now(),
      });
      assert.equal(dupAdded, false, 'Duplicate msgId must be rejected');
      const afterStats = await demoMod.handleDemoRequest('/api/archive/stats');
      assert.equal(afterStats.totalMessages, beforeStats.totalMessages);
      assert.equal(nativeSendCount, beforeSends, 'Must not send duplicate auto-reply');
    });

    // 10. P1-D3: Concurrent payment during slow network send inside ingestIncomingPhoneMessage MUST NOT be lost!
    await check('P1-D3', 'Concurrent payment recorded while auto-reply awaits network is preserved (no loadState->await->saveState clobber)', async () => {
      fakeNativeSendDelayMs = 90;
      const ingestPromise = demoMod.ingestIncomingPhoneMessage({
        eventType: 'message',
        msgId: 'MSG_CONCURRENT_1',
        direction: 'in',
        name: 'مها',
        phone: '967771000111',
        jid: '967771000111@s.whatsapp.net',
        body: 'مرحبا كيف الحال',
        source: 'whatsmeow',
        timestamp: Date.now(),
      });

      // Wait 20ms so ingestIncomingPhoneMessage is mid-await on network send, then record a payment concurrently!
      await new Promise((r) => setTimeout(r, 20));
      await demoMod.handleDemoRequest('/api/customers/1/payments', {
        method: 'POST',
        body: JSON.stringify({ amount: 50, currency: 'SAR', method: 'كريمي', note: 'دفعة متزامنة' }),
      });

      await ingestPromise;
      fakeNativeSendDelayMs = 0;

      const custs = await demoMod.handleDemoRequest('/api/customers');
      const maha = custs.find((c) => c.id === 1);
      assert.equal(
        maha.totals.paid_sar,
        73,
        `Concurrent 50 SAR payment was overwritten! Expected paid_sar=73 (23+50), got ${maha.totals.paid_sar}`
      );
    });

    // 11. P1-D4: Storage quota/write error MUST surface clearly to user instead of silent catch {}
    await check('P1-D4', 'Storage write failure throws visible Arabic error instead of silently dropping payment', async () => {
      if (typeof demoMod.setSimulateStorageFailureForTest === 'function') {
        demoMod.setSimulateStorageFailureForTest(true);
      } else {
        memStorage.failWrites = true;
      }
      let threw = false;
      try {
        await demoMod.handleDemoRequest('/api/customers/1/payments', {
          method: 'POST',
          body: JSON.stringify({ amount: 10, currency: 'SAR', method: 'كاش' }),
        });
      } catch (err) {
        threw = true;
        assert.ok(err.message.length > 0);
      } finally {
        if (typeof demoMod.setSimulateStorageFailureForTest === 'function') {
          demoMod.setSimulateStorageFailureForTest(false);
        }
        memStorage.failWrites = false;
      }
      assert.equal(threw, true, 'Write failure must throw an error to the caller instead of silently succeeding');
    });

    // 12. P1-F1, P1-F2, P1-F3: Backup excludes secrets, takes pre-restore snapshot, matches totals 100%, and rotates 7 auto-backups
    await check('P1-F1..F3', 'Backup excludes secret keys, creates pre-restore snapshot, restores exact totals, and rotates 7 daily backups', async () => {
      const exported = await demoMod.handleDemoRequest('/api/backup/export');
      assert.equal(exported.data.settings.gemini_api_key, undefined, 'Exported backup MUST strip gemini_api_key');
      assert.equal(exported.data.settings.whatsapp_cloud_token, undefined, 'Exported backup MUST strip whatsapp_cloud_token');

      const dashBefore = await demoMod.handleDemoRequest('/api/dashboard');

      // Test daily auto-backup retention (max 7)
      if (typeof demoMod.runDailyAutoBackup === 'function') {
        for (let d = 1; d <= 9; d++) {
          await demoMod.runDailyAutoBackup(`2026-12-0${d}`);
        }
        const autoList = await demoMod.handleDemoRequest('/api/backup/auto-list');
        assert.equal(autoList.backups.length, 7, `Must retain at most 7 daily backups, got ${autoList.backups.length}`);
      } else {
        assert.fail('runDailyAutoBackup / /api/backup/auto-list not implemented yet');
      }

      // Reset store and restore from exported backup -> totals & counts must match 100% + pre-restore snapshot recorded
      await demoMod.handleDemoRequest('/api/store/reset', { method: 'POST' });
      const restoreRes = await demoMod.handleDemoRequest('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: exported, mode: 'replace', restoreSettings: true }),
      });
      assert.equal(restoreRes.ok, true);
      assert.ok(restoreRes.preRestoreSnapshotId, 'Restore must take an automatic pre-restore snapshot first');

      const dashAfter = await demoMod.handleDemoRequest('/api/dashboard');
      assert.equal(dashAfter.stats.customersCount, dashBefore.stats.customersCount);
      assert.equal(dashAfter.stats.totalRevenueSar, dashBefore.stats.totalRevenueSar);
      assert.equal(dashAfter.stats.totalPaidSar, dashBefore.stats.totalPaidSar);
      assert.equal(dashAfter.stats.totalRemainingSar, dashBefore.stats.totalRemainingSar);
    });
  } finally {
    server.close();
  }

  if (failures.length > 0) {
    console.error(`\nPhase 1 TDD Suite finished with ${failures.length} failing check(s).`);
    process.exit(1);
  }
  console.log('\n🎉 ALL PHASE 1 TDD CHECKS PASSED!');
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
