import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import {
  db,
  ROOT_DIR,
  UPLOADS_DIR,
  getSettings,
  getPublicSettings,
  updateSettings,
  findOrCreateCustomer,
  createCustomerStrict,
  normalizePhone,
  archiveMessage,
  getKnownSupplierPhones,
  reclassifyContact,
  getActiveBatch,
  getCustomerSummary,
  recordAuditLog,
  listAuditLogs,
  clearDemoData,
  resetAllStoreData,
  summarizeBackupPayload,
  exportFullBackup,
  restoreFullBackup,
  saveServerAutoBackup,
  listServerAutoBackups,
} from './db.mjs';
import {
  isLoopbackAddress,
  generatePairingToken,
  safeTokenEqual,
  isAllowedCorsOrigin,
  verifyMetaWebhookSignature,
  validateUploadedFileContent,
} from './security.mjs';
import { calculateSheinPricing, buildQuoteReplyAr, buildInvoiceTextAr, formatDualPrice } from './pricing.mjs';
import {
  computeBatchMetrics,
  computeDashboardFinancials,
  normalizePaymentAmounts,
  buildFinancialReports,
} from '../shared/accounting.mjs';
import { lookupSheinProduct, buildSheinSearchUrl } from './shein.mjs';
import { analyzeAndMatchProductImage } from './ai.mjs';
import { whatsappManager } from './whatsapp.mjs';
import { parseWhatsAppExportText } from './chatParser.mjs';
import { classifyContactFromContent } from './classifier.mjs';

const app = express();

// P4-1: Strict CORS allowlist (blocks untrusted third-party websites)
app.use(
  cors({
    origin(origin, cb) {
      const settings = getSettings();
      const allowed = isAllowedCorsOrigin(origin, {
        enableLanAccess: settings.enable_lan_access === '1' || process.env.WASITA_LAN === '1',
      });
      if (allowed) return cb(null, true);
      return cb(null, false);
    },
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Store-Pairing-Token'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })
);

// P4-3: Capture rawBody for Meta X-Hub-Signature-256 HMAC verification
app.use(
  express.json({
    limit: '60mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

// P4-1: Pairing token guard for ALL /api/* and /uploads/* requests
function extractPairingToken(req) {
  const hdr = req.headers['x-store-pairing-token'];
  if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const q = req.query?.token;
  if (typeof q === 'string' && q.trim()) return q.trim();
  return '';
}

function enforcePairingToken(req, res, next) {
  // Meta webhook uses its own verify_token + X-Hub-Signature-256
  if (req.path === '/api/whatsapp/webhook') return next();
  if (req.method === 'OPTIONS') return next();

  const settings = getSettings();
  const activeToken = String(settings.server_pairing_token || '').trim();
  const remoteIp = req.socket?.remoteAddress || req.ip || '';
  const isLoopback = isLoopbackAddress(remoteIp);
  const origin = String(req.headers.origin || '').toLowerCase();
  const isExtensionOrigin = origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://');

  // Require pairing token when:
  // 1) Request comes from a non-loopback device (phone on LAN), OR
  // 2) enforce_pairing_token is explicitly enabled, OR
  // 3) Cross-origin browser extension calls with an active token configured
  const tokenRequired =
    !isLoopback ||
    settings.enforce_pairing_token === '1' ||
    (isExtensionOrigin && Boolean(activeToken));

  if (!tokenRequired) return next();

  if (!activeToken) {
    return res.status(401).json({
      error: 'تم إيقاف رمز الاقتران — أنشئي رمز اقتران جديداً من إعدادات الأمان على الكمبيوتر.',
    });
  }
  const provided = extractPairingToken(req);
  if (!safeTokenEqual(provided, activeToken)) {
    return res.status(401).json({
      error: 'رمز الاقتران غير صحيح أو مفقود (X-Store-Pairing-Token).',
    });
  }
  return next();
}

app.use('/api', enforcePairingToken);
app.use(
  '/uploads',
  enforcePairingToken,
  (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    next();
  },
  express.static(UPLOADS_DIR)
);

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname || '.jpg').toLowerCase() || '.jpg';
    const safeExt = /^[.][a-z0-9]{1,6}$/.test(ext) ? ext : '.bin';
    cb(null, `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${safeExt}`);
  },
});
const upload = multer({ storage, limits: { fileSize: 15 * 1024 * 1024 } });

// P4-3: Validate real file content (magic bytes) right after multer parses an upload
function requireSafeUpload(opts = {}) {
  return (req, res, next) => {
    if (!req.file) return next();
    const target = req.file.buffer ? req.file.buffer : req.file.path;
    const check = validateUploadedFileContent(target, {
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
      ...opts,
    });
    if (!check.ok) {
      if (req.file.path) {
        try {
          fs.unlinkSync(req.file.path);
        } catch {
          // ignore
        }
      }
      return res.status(400).json({ error: check.error });
    }
    return next();
  };
}

// ===================== DASHBOARD =====================
app.get('/api/dashboard', (req, res) => {
  const settings = getSettings();
  const customersCount = Number(
    db.prepare("SELECT COUNT(*) AS c FROM customers WHERE COALESCE(contact_type, 'customer') = 'customer'").get().c || 0
  );
  const suppliersCount = Number(
    db.prepare("SELECT COUNT(*) AS c FROM customers WHERE contact_type = 'supplier'").get().c || 0
  );
  const needsHumanCount = Number(
    db.prepare("SELECT COUNT(*) AS c FROM customers WHERE COALESCE(needs_human, 0) = 1").get().c || 0
  );
  const pendingDrafts = Number(db.prepare("SELECT COUNT(*) AS c FROM messages WHERE status = 'draft'").get().c || 0);
  const allItems = db.prepare('SELECT * FROM order_items').all();
  const allPayments = db.prepare('SELECT * FROM payments').all();
  const allBatches = db.prepare('SELECT * FROM batches').all();
  const quotedItems = allItems.filter((i) => i.status === 'quoted').length;
  const catalogCount = Number(db.prepare('SELECT COUNT(*) AS c FROM catalog_items').get().c || 0);
  const batchesCount = allBatches.length;

  const financials = computeDashboardFinancials(allItems, allPayments, allBatches, settings);
  const activeOrders = allItems.filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
  const sortedItems = activeOrders
    .filter((i) => i.status === 'sorted' || i.status === 'delivered')
    .reduce((s, i) => s + Number(i.quantity || 1), 0);

  const recentDrafts = db
    .prepare(`
      SELECT m.*, c.name AS customer_name, c.phone AS customer_phone, c.bag_number
      FROM messages m
      JOIN customers c ON c.id = m.customer_id
      WHERE m.status = 'draft'
      ORDER BY m.id DESC LIMIT 10
    `)
    .all();

  res.json({
    whatsapp: whatsappManager.getStatus(),
    settings: {
      store_name: settings.store_name,
      sar_to_yer_rate: Number(settings.sar_to_yer_rate || 530),
      bot_mode: settings.bot_mode,
      default_display_currency: settings.default_display_currency || 'BOTH',
      include_shipping_in_profit: settings.include_shipping_in_profit || '0',
      has_gemini_key: Boolean(settings.gemini_api_key && settings.gemini_api_key.trim().length > 10),
    },
    stats: {
      customersCount,
      suppliersCount,
      needsHumanCount,
      totalPieces: financials.totalPieces,
      pendingDrafts,
      quotedItems,
      awaitingSort: financials.pendingSortCount,
      sortedItems,
      catalogCount,
      batchesCount,
      totalRevenueSar: financials.totalRevenueSar,
      totalRevenueYer: financials.totalRevenueYer,
      totalCostSar: financials.totalCostSar,
      totalShippingCollectedSar: financials.totalShippingCollectedSar,
      totalShippingCollectedYer: financials.totalShippingCollectedYer,
      totalProfitSar: financials.totalProfitSar,
      totalProfitYer: financials.totalProfitYer,
      totalPaidSar: financials.totalPaidSar,
      totalPaidYer: financials.totalPaidYer,
      totalRemainingSar: financials.totalRemainingSar,
      totalRemainingYer: financials.totalRemainingYer,
      includeShippingInProfit: financials.includeShippingInProfit,
    },
    recentDrafts,
  });
});

// ===================== WHATSAPP =====================
app.get('/api/whatsapp/status', (req, res) => {
  res.json(whatsappManager.getStatus());
});

app.post('/api/whatsapp/connect', async (req, res) => {
  try {
    const pairingPhone = String(req.body?.phone || '').trim();
    const replaceSession = Boolean(req.body?.replaceSession);
    const status = await whatsappManager.connect({ pairingPhone, replaceSession });
    res.json(status);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/reconnect', async (req, res) => {
  try {
    const status = await whatsappManager.reconnect();
    res.json(status);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/pairing-code', async (req, res) => {
  try {
    const phone = String(req.body?.phone || '').replace(/\D+/g, '');
    if (phone.length < 9) {
      return res.status(400).json({ error: 'يرجى إدخال رقم الواتساب كاملاً مع رمز الدولة (مثلاً: 967771234567)' });
    }
    const replaceSession = Boolean(req.body?.replaceSession);
    const status = await whatsappManager.connect({ pairingPhone: phone, replaceSession });
    res.json(status);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/disconnect', async (req, res) => {
  try {
    const clearAuth = Boolean(req.body?.clearAuth);
    const status = await whatsappManager.disconnect(clearAuth);
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Official Meta WhatsApp Cloud API Webhook (ready when switching to Cloud API)
app.get('/api/whatsapp/webhook', (req, res) => {
  const settings = getSettings();
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === settings.whatsapp_cloud_verify_token) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/api/whatsapp/webhook', async (req, res) => {
  const settings = getSettings();
  const appSecret = String(settings.whatsapp_app_secret || process.env.WHATSAPP_APP_SECRET || '').trim();
  const signature = req.headers['x-hub-signature-256'];
  if (!appSecret) {
    return res.status(403).json({
      error: 'Webhook غير مفعّل: يرجى حفظ سر تطبيق Meta (whatsapp_app_secret) في الإعدادات أولاً.',
    });
  }
  if (!verifyMetaWebhookSignature(req.rawBody || Buffer.from(JSON.stringify(req.body || {})), signature, appSecret)) {
    return res.status(401).json({ error: 'توقيع Meta غير صالح (X-Hub-Signature-256).' });
  }
  res.sendStatus(200);
  try {
    const entry = req.body?.entry?.[0]?.changes?.[0]?.value;
    const msg = entry?.messages?.[0];
    if (!msg) return;
    const from = msg.from;
    const contactName = entry?.contacts?.[0]?.profile?.name || '';
    const body = msg.text?.body || msg.image?.caption || '';
    const customer = findOrCreateCustomer({ phone: from, name: contactName });
    await whatsappManager.ingestCustomerMessage({
      customer,
      body,
      mediaType: msg.type === 'image' ? 'image' : 'text',
    });
  } catch (err) {
    console.error('[CloudAPI Webhook] error:', err.message);
  }
});

// Simulate incoming WhatsApp customer message (with optional product photo or file!)
app.post('/api/whatsapp/simulate', upload.single('image'), requireSafeUpload({ allowTextExport: true }), async (req, res) => {
  try {
    const { phone, name, body } = req.body;
    if (!phone && !name) {
      return res.status(400).json({ error: 'يرجى تحديد جهة الاتصال أو رقم الواتساب.' });
    }
    const mediaUrl = req.file ? `/uploads/${req.file.filename}` : '';
    const mime = req.file?.mimetype || '';
    const mediaName = req.file?.originalname || '';
    const mediaType = !req.file
      ? 'text'
      : mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('audio/')
      ? 'audio'
      : mime.startsWith('video/')
      ? 'video'
      : 'document';
    const initialClass = classifyContactFromContent({
      text: body || '',
      contactName: name || '',
      phone: phone || '',
      mediaType,
      knownSupplierPhones: getKnownSupplierPhones(),
    });
    const customer = findOrCreateCustomer({
      phone: phone || `96777${Math.floor(1000000 + Math.random() * 8999999)}`,
      name: name || '',
      contactType: req.body?.contact_type || initialClass.contactType,
      classificationSource: req.body?.contact_type ? 'manual' : 'auto',
    });
    const outcome = await whatsappManager.ingestCustomerMessage({
      customer,
      body: body || '',
      mediaUrl,
      mediaType,
      mediaName,
      mediaMime: mime,
    });
    const updatedCustomer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
    res.json({ ok: true, customer: updatedCustomer, outcome });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== CHATS, FULL ARCHIVE & IMPORT =====================
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const backupUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024 } });

app.get('/api/archive/stats', (req, res) => {
  const row = db
    .prepare(`
      SELECT
        COUNT(*) AS totalMessages,
        SUM(CASE WHEN media_url != '' OR media_type IN ('image','video','audio','document','sticker') THEN 1 ELSE 0 END) AS mediaCount,
        SUM(CASE WHEN is_deleted_remote = 1 THEN 1 ELSE 0 END) AS deletedPreservedCount,
        SUM(CASE WHEN is_edited = 1 THEN 1 ELSE 0 END) AS editedCount,
        SUM(CASE WHEN is_history = 1 THEN 1 ELSE 0 END) AS historyCount
      FROM messages
      WHERE status != 'rejected'
    `)
    .get();
  const typeRows = db
    .prepare("SELECT COALESCE(contact_type, 'customer') AS ct, COUNT(*) AS c FROM customers GROUP BY ct")
    .all();
  const typeCounts = { all: 0, customer: 0, supplier: 0, other: 0 };
  for (const r of typeRows) {
    const cnt = Number(r.c || 0);
    typeCounts.all += cnt;
    if (r.ct === 'supplier') typeCounts.supplier += cnt;
    else if (r.ct === 'other') typeCounts.other += cnt;
    else typeCounts.customer += cnt;
  }
  res.json({
    chatsCount: typeCounts.all,
    typeCounts,
    totalMessages: Number(row?.totalMessages || 0),
    mediaCount: Number(row?.mediaCount || 0),
    deletedPreservedCount: Number(row?.deletedPreservedCount || 0),
    editedCount: Number(row?.editedCount || 0),
    historyCount: Number(row?.historyCount || 0),
  });
});

app.get('/api/chats', (req, res) => {
  const q = String(req.query.q || '').trim();
  const filter = String(req.query.filter || 'all').trim();
  const contactType = String(req.query.type || 'all').trim();
  const whereClauses = ['1=1'];
  const params = [];

  if (['customer', 'supplier', 'other'].includes(contactType)) {
    whereClauses.push("COALESCE(c.contact_type, 'customer') = ?");
    params.push(contactType);
  }

  if (q) {
    const pattern = `%${q}%`;
    whereClauses.push(`(
      LOWER(c.name) LIKE LOWER(?) OR
      c.phone LIKE ? OR
      CAST(COALESCE(c.bag_number, '') AS TEXT) LIKE ? OR
      EXISTS (
        SELECT 1 FROM messages m
        WHERE m.customer_id = c.id
          AND (LOWER(m.body) LIKE LOWER(?) OR LOWER(m.original_body) LIKE LOWER(?) OR LOWER(m.media_name) LIKE LOWER(?))
      )
    )`);
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }

  if (filter === 'drafts') {
    whereClauses.push("EXISTS (SELECT 1 FROM messages m WHERE m.customer_id = c.id AND m.status = 'draft')");
  } else if (filter === 'deleted') {
    whereClauses.push('EXISTS (SELECT 1 FROM messages m WHERE m.customer_id = c.id AND m.is_deleted_remote = 1)');
  } else if (filter === 'media') {
    whereClauses.push("EXISTS (SELECT 1 FROM messages m WHERE m.customer_id = c.id AND (m.media_url != '' OR m.media_type != 'text'))");
  }

  const customers = db
    .prepare(`
      SELECT c.*,
        (SELECT body FROM messages m WHERE m.customer_id = c.id AND m.status != 'rejected' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
        (SELECT created_at FROM messages m WHERE m.customer_id = c.id AND m.status != 'rejected' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at,
        (SELECT COUNT(*) FROM messages m WHERE m.customer_id = c.id AND m.status = 'draft') AS draft_count,
        (SELECT COUNT(*) FROM messages m WHERE m.customer_id = c.id AND m.is_deleted_remote = 1) AS deleted_count,
        (SELECT COUNT(*) FROM messages m WHERE m.customer_id = c.id AND (m.media_url != '' OR m.media_type != 'text')) AS media_count,
        (SELECT COUNT(*) FROM messages m WHERE m.customer_id = c.id AND m.status != 'rejected') AS total_messages
      FROM customers c
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY COALESCE(last_message_at, c.updated_at) DESC
    `)
    .all(...params);
  res.json(customers);
});

app.get('/api/chats/:customerId/messages', (req, res) => {
  const customerId = Number(req.params.customerId);
  const q = String(req.query.q || '').trim();
  db.prepare('UPDATE customers SET unread_count = 0 WHERE id = ?').run(customerId);
  const summary = getCustomerSummary(customerId);
  if (!summary) return res.status(404).json({ error: 'جهة الاتصال غير موجودة' });
  let sql = 'SELECT * FROM messages WHERE customer_id = ?';
  const params = [customerId];
  if (q) {
    const pattern = `%${q}%`;
    sql += ' AND (LOWER(body) LIKE LOWER(?) OR LOWER(original_body) LIKE LOWER(?) OR LOWER(media_name) LIKE LOWER(?))';
    params.push(pattern, pattern, pattern);
  }
  sql += ' ORDER BY created_at ASC, id ASC';
  const messages = db.prepare(sql).all(...params);
  res.json({ customer: summary, messages });
});

app.post('/api/chats/import', memUpload.single('file'), requireSafeUpload({ allowTextExport: true }), (req, res) => {
  try {
    const rawText = req.file ? req.file.buffer.toString('utf8') : String(req.body?.rawText || '');
    if (!rawText.trim()) {
      return res.status(400).json({ error: 'الملف أو نص المحادثة فارغ' });
    }
    const ownerName = String(req.body?.ownerName || '').trim();
    const parsed = parseWhatsAppExportText(rawText, { ownerName });

    if (req.body?.previewOnly === 'true' || req.body?.previewOnly === true) {
      return res.json({
        ok: true,
        preview: true,
        senders: parsed.senders,
        totalCount: parsed.messages.length,
        sample: parsed.messages.slice(0, 5),
      });
    }

    const contactNameInput = String(req.body?.name || '').trim();
    const phoneInput = normalizePhone(req.body?.phone || '');
    const inferredContactSender = parsed.senders.find(
      (s) => !ownerName || !s.name.toLowerCase().includes(ownerName.toLowerCase())
    )?.name;
    const finalName = contactNameInput || inferredContactSender || 'محادثة مستوردة';
    const finalPhone = phoneInput || `import_${Date.now()}`;

    const explicitType = ['customer', 'supplier', 'other'].includes(req.body?.contact_type)
      ? req.body.contact_type
      : '';
    const sampleText = parsed.messages
      .filter((m) => m.direction === 'in')
      .slice(0, 25)
      .map((m) => m.body)
      .join('\n');
    const inferredClass = classifyContactFromContent({
      text: sampleText,
      contactName: finalName,
      phone: finalPhone,
      knownSupplierPhones: getKnownSupplierPhones(),
    });

    const customer = findOrCreateCustomer({
      phone: finalPhone,
      name: finalName,
      contactType: explicitType || inferredClass.contactType,
      classificationSource: explicitType ? 'manual' : 'auto',
    });
    const dupCheckStmt = db.prepare(
      'SELECT id FROM messages WHERE customer_id = ? AND direction = ? AND body = ? AND created_at = ? LIMIT 1'
    );

    let importedCount = 0;
    let skippedCount = 0;
    db.exec('BEGIN');
    try {
      for (const m of parsed.messages) {
        const exists = dupCheckStmt.get(customer.id, m.direction, m.body, m.createdAt);
        if (exists) {
          skippedCount++;
          continue;
        }
        archiveMessage({
          customerId: customer.id,
          direction: m.direction,
          body: m.body,
          mediaType: m.mediaType,
          mediaName: m.mediaName,
          status: m.direction === 'out' ? 'sent' : 'received',
          isAi: 0,
          isHistory: 1,
          createdAt: m.createdAt,
        });
        importedCount++;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    res.json({ ok: true, importedCount, skippedCount, senders: parsed.senders, customer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/chats/:customerId/send', async (req, res) => {
  try {
    const customerId = Number(req.params.customerId);
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ error: 'جهة الاتصال غير موجودة' });
    const text = String(req.body?.body || '').trim();
    if (!text) return res.status(400).json({ error: 'الرسالة فارغة' });
    const manualLaunch = Boolean(req.body?.manualLaunch);
    const result = await whatsappManager.sendMessage(customer, text, { isAi: false, manualLaunch });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/messages/:id/approve', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const editedBody = req.body?.body;
    const manualLaunch = Boolean(req.body?.manualLaunch);
    const result = await whatsappManager.approveDraft(id, editedBody, { manualLaunch });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/messages/:id/retry', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await whatsappManager.retryMessage(id);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
});

app.post('/api/messages/:id/reject', (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE messages SET status = 'rejected' WHERE id = ?").run(id);
  res.json({ ok: true });
});

// ===================== CUSTOMERS & CARTS & PAYMENTS =====================
app.get('/api/customers', (req, res) => {
  const typeFilter = String(req.query.type || 'customer').trim();
  let rows;
  if (typeFilter === 'all') {
    rows = db.prepare('SELECT id FROM customers ORDER BY COALESCE(bag_number, 999999) ASC, id DESC').all();
  } else if (['supplier', 'other'].includes(typeFilter)) {
    rows = db.prepare('SELECT id FROM customers WHERE contact_type = ? ORDER BY updated_at DESC').all(typeFilter);
  } else {
    rows = db
      .prepare("SELECT id FROM customers WHERE COALESCE(contact_type, 'customer') = 'customer' ORDER BY COALESCE(bag_number, 999999) ASC, id ASC")
      .all();
  }
  const list = rows.map((r) => getCustomerSummary(r.id)).filter(Boolean);
  res.json(list);
});

app.post('/api/customers', (req, res) => {
  try {
    const { name, phone, city = '', notes = '', contact_type = 'customer' } = req.body;
    const created = createCustomerStrict({
      name,
      phone,
      city,
      notes,
      contactType: contact_type,
    });
    res.json(created);
  } catch (err) {
    res.status(err.statusCode || 500).json({
      error: err.message,
      existingCustomer: err.existingCustomer || undefined,
    });
  }
});

app.patch('/api/customers/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'جهة الاتصال غير موجودة' });
  const name = req.body.name !== undefined ? String(req.body.name).trim() || existing.name : existing.name;
  const city = req.body.city ?? existing.city;
  const notes = req.body.notes ?? existing.notes;
  const ai_enabled = req.body.ai_enabled !== undefined ? (req.body.ai_enabled ? 1 : 0) : existing.ai_enabled;
  const needs_human = req.body.needs_human !== undefined ? (req.body.needs_human ? 1 : 0) : existing.needs_human || 0;
  let phone = existing.phone;
  let jid = existing.jid;
  if (req.body.phone !== undefined) {
    const cleanPhone = normalizePhone(req.body.phone);
    if (cleanPhone && cleanPhone !== existing.phone) {
      const dup = db.prepare('SELECT id, name FROM customers WHERE phone = ? AND id != ?').get(cleanPhone, id);
      if (dup) {
        return res.status(409).json({ error: `رقم الواتساب (${cleanPhone}) مسجّل لجهة اتصال أخرى (${dup.name})` });
      }
      phone = cleanPhone;
      if (!jid || jid.endsWith('@s.whatsapp.net')) jid = `${cleanPhone}@s.whatsapp.net`;
    }
  }
  db.prepare(
    "UPDATE customers SET name = ?, phone = ?, jid = ?, city = ?, notes = ?, ai_enabled = ?, needs_human = ?, updated_at = datetime('now','localtime') WHERE id = ?"
  ).run(name, phone, jid, city, notes, ai_enabled, needs_human, id);
  if (req.body.contact_type && ['customer', 'supplier', 'other'].includes(req.body.contact_type)) {
    reclassifyContact(id, req.body.contact_type, 'manual');
  }
  res.json(getCustomerSummary(id));
});

app.delete('/api/customers/:id', (req, res) => {
  db.prepare('DELETE FROM customers WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.post('/api/customers/:id/payments', (req, res) => {
  const customerId = Number(req.params.id);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return res.status(404).json({ error: 'الزبونة غير موجودة' });

  const settings = getSettings();
  const rate = Number(req.body.exchange_rate_used || settings.sar_to_yer_rate || 530);
  const currency = req.body.currency === 'YER' ? 'YER' : 'SAR';
  const amount = Number(req.body.amount || 0);
  if (amount <= 0) return res.status(400).json({ error: 'يرجى إدخال مبلغ صحيح' });

  const norm = normalizePaymentAmounts({ amount, currency, rate });
  const ins = db
    .prepare(
      'INSERT INTO payments (customer_id, amount_sar, amount_yer, currency, original_amount, exchange_rate_used, method, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      customerId,
      norm.amount_sar,
      norm.amount_yer,
      norm.currency,
      norm.original_amount,
      norm.exchange_rate_used,
      req.body.method || 'كريمي',
      req.body.note || ''
    );

  recordAuditLog({
    entityType: 'payment',
    entityId: Number(ins.lastInsertRowid),
    action: 'created',
    fromValue: '',
    toValue: `${norm.original_amount} ${norm.currency} @ ${norm.exchange_rate_used}`,
    note: `دفعة للزبونة ${customer.name} (${req.body.method || 'كريمي'})`,
  });

  res.json(getCustomerSummary(customerId));
});

app.patch('/api/payments/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'الدفعة المالية غير موجودة' });
  const settings = getSettings();
  const rate = Number(req.body.exchange_rate_used || existing.exchange_rate_used || settings.sar_to_yer_rate || 530);
  const currency = req.body.currency ? (req.body.currency === 'YER' ? 'YER' : 'SAR') : existing.currency;
  const rawAmount =
    req.body.amount !== undefined
      ? Number(req.body.amount)
      : currency === 'YER'
      ? Number(existing.original_amount || existing.amount_yer)
      : Number(existing.original_amount || existing.amount_sar);
  if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
    return res.status(400).json({ error: 'يرجى إدخال مبلغ صحيح أكبر من صفر' });
  }
  const norm = normalizePaymentAmounts({ amount: rawAmount, currency, rate });
  const method = req.body.method !== undefined ? String(req.body.method) : existing.method;
  const note = req.body.note !== undefined ? String(req.body.note) : existing.note;
  db.prepare(
    'UPDATE payments SET amount_sar = ?, amount_yer = ?, currency = ?, original_amount = ?, exchange_rate_used = ?, method = ?, note = ? WHERE id = ?'
  ).run(norm.amount_sar, norm.amount_yer, norm.currency, norm.original_amount, norm.exchange_rate_used, method, note, id);

  recordAuditLog({
    entityType: 'payment',
    entityId: id,
    action: 'updated',
    fromValue: `${existing.original_amount || existing.amount_sar} ${existing.currency}`,
    toValue: `${norm.original_amount} ${norm.currency} @ ${norm.exchange_rate_used}`,
    note: method,
  });

  res.json(getCustomerSummary(existing.customer_id));
});

app.delete('/api/payments/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  db.prepare('DELETE FROM payments WHERE id = ?').run(id);
  if (existing) {
    recordAuditLog({
      entityType: 'payment',
      entityId: id,
      action: 'deleted',
      fromValue: `${existing.original_amount || existing.amount_sar} ${existing.currency}`,
      toValue: '',
      note: 'حذف دفعة مالية',
    });
  }
  res.json({ ok: true });
});

app.post('/api/customers/:id/send-invoice', async (req, res) => {
  try {
    const customerId = Number(req.params.id);
    const summary = getCustomerSummary(customerId);
    if (!summary) return res.status(404).json({ error: 'الزبونة غير موجودة' });
    const settings = getSettings();
    const invoiceText = buildInvoiceTextAr(summary, settings);

    // P3-C4: Support sending a real rendered PNG invoice image via Baileys!
    let imageBuffer = null;
    let mediaUrl = '';
    const rawImg = String(req.body?.imageBase64 || '').trim();
    if (rawImg) {
      const b64 = rawImg.includes(';base64,') ? rawImg.split(';base64,')[1] : rawImg;
      imageBuffer = Buffer.from(b64, 'base64');
      if (imageBuffer.length > 0) {
        const fname = `invoice_${customerId}_${Date.now()}.png`;
        fs.writeFileSync(path.join(UPLOADS_DIR, fname), imageBuffer);
        mediaUrl = `/uploads/${fname}`;
      } else {
        imageBuffer = null;
      }
    }

    const sendRes = await whatsappManager.sendMessage(summary, invoiceText, {
      isAi: false,
      imageBuffer,
      imageMime: 'image/png',
      mediaUrl,
    });
    res.json({ ok: true, invoiceText, mediaUrl, sentAsImage: Boolean(imageBuffer), ...sendRes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== ORDER ITEMS & SHEIN PRICING =====================
app.post('/api/ai/analyze-image', memUpload.single('image'), requireSafeUpload(), async (req, res) => {
  try {
    const messageId = req.body?.messageId ? Number(req.body.messageId) : null;
    const text = String(req.body?.text || '').trim();
    const imageBase64 = req.file ? req.file.buffer.toString('base64') : String(req.body?.imageBase64 || '');
    const imageMime = req.file?.mimetype || String(req.body?.imageMime || 'image/jpeg');

    const result = await analyzeAndMatchProductImage({
      messageId,
      text,
      imageBase64,
      imageMime,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/shein/lookup', async (req, res) => {
  try {
    const { url = '', sku = '', query = '', manualRedPrice = 0, sourceCurrency = 'SAR', quantity = 1 } = req.body;
    const fallbackSearch = url || buildSheinSearchUrl(sku || query);
    let info = {
      ok: true,
      url: url || '',
      searchUrl: fallbackSearch,
      sku,
      title: query || '',
      imageUrl: '',
      redPrice: Number(manualRedPrice || 0),
      originalPrice: 0,
      currency: sourceCurrency,
    };

    if ((url || sku || query) && Number(manualRedPrice || 0) <= 0) {
      info = await lookupSheinProduct({ url, sku, query });
      if (!info.searchUrl) info.searchUrl = fallbackSearch;
    }

    const effectiveRed = Number(manualRedPrice || info.redPrice || 0);
    const pricing =
      effectiveRed > 0
        ? calculateSheinPricing({
            redPrice: effectiveRed,
            originalPrice: info.originalPrice || effectiveRed,
            sourceCurrency: info.currency || sourceCurrency,
            quantity,
          })
        : null;

    const suggestedReply = pricing
      ? buildQuoteReplyAr({ title: info.title, sku: info.sku || sku, pricing, sourceType: 'shein' })
      : '';

    res.json({ info, pricing, suggestedReply });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint for the bundled SHEIN Chrome Extension!
app.post('/api/shein/capture', (req, res) => {
  try {
    const { customerId, title, sku, url, imageUrl, redPrice, originalPrice, currency = 'SAR', size = '', color = '', quantity = 1 } = req.body;
    const pricing = calculateSheinPricing({
      redPrice: Number(redPrice || 0),
      originalPrice: Number(originalPrice || redPrice || 0),
      sourceCurrency: currency,
      quantity,
    });

    if (customerId) {
      const batch = getActiveBatch('shein', 'SHEIN');
      const ins = db
        .prepare(`
          INSERT INTO order_items (
            customer_id, batch_id, source_type, supplier_name, title, sku, product_url, image_url,
            size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar,
            unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status
          ) VALUES (?, ?, 'shein', 'SHEIN', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')
        `)
        .run(
          Number(customerId), batch.id, title || `منتج شي إن ${sku || ''}`, sku || '', url || '', imageUrl || '',
          size, color, pricing.quantity, pricing.original_price_sar, pricing.red_price_sar,
          pricing.commission_sar, pricing.shipping_sar, pricing.unit_cost_sar,
          pricing.unit_sell_sar, pricing.unit_sell_yer, pricing.total_sell_sar, pricing.total_sell_yer
        );
      return res.json({ ok: true, itemId: ins.lastInsertRowid, pricing });
    }
    res.json({ ok: true, pricing, suggestedReply: buildQuoteReplyAr({ title, sku, size, color, pricing }) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/order-items', (req, res) => {
  const { status, customerId, batchId } = req.query;
  let sql = `
    SELECT oi.*, c.name AS customer_name, c.phone AS customer_phone, c.bag_number
    FROM order_items oi
    JOIN customers c ON c.id = oi.customer_id
    WHERE 1=1
  `;
  const params = [];
  if (status) { sql += ' AND oi.status = ?'; params.push(status); }
  if (customerId) { sql += ' AND oi.customer_id = ?'; params.push(Number(customerId)); }
  if (batchId) { sql += ' AND oi.batch_id = ?'; params.push(Number(batchId)); }
  sql += ' ORDER BY oi.id DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/order-items', upload.single('image'), requireSafeUpload(), (req, res) => {
  try {
    const b = req.body;
    const customerId = Number(b.customer_id);
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ error: 'الزبونة غير موجودة' });

    const sourceType = b.source_type === 'supplier' ? 'supplier' : 'shein';
    const supplierName = b.supplier_name || (sourceType === 'shein' ? 'SHEIN' : 'تاجر محلي');
    const quantity = Math.max(1, Number(b.quantity || 1));
    const status = b.status || 'confirmed';
    const settings = getSettings();
    const rate = Number(settings.sar_to_yer_rate || 530);

    let pricing;
    if (sourceType === 'shein') {
      pricing = calculateSheinPricing({
        redPrice: Number(b.red_price_sar || 0),
        originalPrice: Number(b.original_price_sar || b.red_price_sar || 0),
        sourceCurrency: b.source_currency || 'SAR',
        quantity,
        settingsOverride: settings,
      });
      if (Number(b.custom_sell_sar || 0) > 0) {
        pricing.unit_sell_sar = Number(b.custom_sell_sar);
        pricing.unit_sell_yer = Math.round(pricing.unit_sell_sar * rate);
        pricing.total_sell_sar = Number((pricing.unit_sell_sar * quantity).toFixed(2));
        pricing.total_sell_yer = Math.round(pricing.total_sell_sar * rate);
        pricing.commission_sar = Number((pricing.unit_sell_sar - pricing.unit_cost_sar - pricing.shipping_sar).toFixed(2));
      }
    } else {
      const unitCost = Number(b.unit_cost_sar || b.red_price_sar || 0);
      const unitSell = Number(b.unit_sell_sar || b.custom_sell_sar || unitCost);
      const unitSellYer = Number(b.unit_sell_yer || Math.round(unitSell * rate));
      pricing = {
        original_price_sar: unitSell,
        red_price_sar: unitCost,
        commission_sar: Number((unitSell - unitCost).toFixed(2)),
        shipping_sar: 0,
        unit_cost_sar: unitCost,
        unit_sell_sar: unitSell,
        unit_sell_yer: unitSellYer,
        total_sell_sar: Number((unitSell * quantity).toFixed(2)),
        total_sell_yer: Math.round(unitSellYer * quantity),
      };
    }

    // P3-A1: Quoted items NEVER belong to a batch!
    const batchId =
      status === 'quoted'
        ? null
        : b.batch_id
        ? Number(b.batch_id)
        : getActiveBatch(sourceType, supplierName).id;
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : b.image_url || '';

    const ins = db
      .prepare(`
        INSERT INTO order_items (
          customer_id, batch_id, source_type, supplier_name, title, sku, product_url, image_url,
          size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar,
          unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, exchange_rate_used, status, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        customerId, batchId, sourceType, supplierName, b.title || 'منتج جديد', b.sku || '', b.product_url || '', imageUrl,
        b.size || '', b.color || '', quantity, pricing.original_price_sar, pricing.red_price_sar,
        pricing.commission_sar, pricing.shipping_sar, pricing.unit_cost_sar,
        pricing.unit_sell_sar, pricing.unit_sell_yer, pricing.total_sell_sar, pricing.total_sell_yer, rate, status, b.notes || ''
      );

    const created = db.prepare('SELECT * FROM order_items WHERE id = ?').get(ins.lastInsertRowid);
    recordAuditLog({
      entityType: 'order_item',
      entityId: created.id,
      action: 'created',
      fromValue: '',
      toValue: status,
      note: `${created.title} ×${quantity} (${pricing.total_sell_sar} ر.س / ${pricing.total_sell_yer} ر.ي @ ${rate})`,
    });
    res.json({ ok: true, item: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// P3-C1: List all order items enriched with customer info for the Orders Pipeline board
app.get('/api/order-items', (req, res) => {
  const statusFilter = String(req.query.status || '').trim();
  const sql = `
    SELECT oi.*, c.name AS customer_name, c.phone AS customer_phone, c.bag_number, c.city AS customer_city
    FROM order_items oi
    JOIN customers c ON c.id = oi.customer_id
    ${statusFilter ? 'WHERE oi.status = ?' : ''}
    ORDER BY oi.id DESC
    LIMIT 400
  `;
  const rows = statusFilter ? db.prepare(sql).all(statusFilter) : db.prepare(sql).all();
  res.json(rows);
});

app.patch('/api/order-items/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM order_items WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'القطعة غير موجودة' });

  const settings = getSettings();
  const rate = Number(settings.sar_to_yer_rate || 530);
  const catalogMatch = req.body.catalog_item_id
    ? db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(Number(req.body.catalog_item_id))
    : null;

  const status = req.body.status ?? existing.status;
  const size = req.body.size ?? existing.size;
  const color = req.body.color ?? existing.color;
  const quantity = req.body.quantity !== undefined ? Math.max(1, Number(req.body.quantity)) : existing.quantity;
  let sourceType = catalogMatch ? 'supplier' : existing.source_type;
  let supplierName = catalogMatch ? catalogMatch.supplier_name : existing.supplier_name;
  let sku = req.body.sku ?? (catalogMatch?.sku || existing.sku);
  let title = req.body.title ?? (catalogMatch?.title || existing.title);
  const notes = req.body.notes ?? existing.notes;
  let batchId = req.body.batch_id !== undefined ? req.body.batch_id : existing.batch_id;

  // P3-A1: Never attach quoted items to any batch; assign active batch ONLY when confirmed!
  if (status === 'quoted') {
    batchId = null;
  } else if (existing.status === 'quoted' && status !== 'cancelled' && !batchId) {
    batchId = getActiveBatch(sourceType, supplierName).id;
  }

  let redPriceSar = existing.red_price_sar;
  let commissionSar = existing.commission_sar;
  let shippingSar = existing.shipping_sar;
  let unitCostSar = existing.unit_cost_sar;
  let unitSellSar = existing.unit_sell_sar;
  let unitSellYer = existing.unit_sell_yer;
  let exchangeRateUsed = existing.exchange_rate_used || rate;

  if (catalogMatch) {
    const cSellSar = Number(catalogMatch.sell_sar || 0);
    const cCostSar = Number(catalogMatch.cost_sar || 0);
    redPriceSar = cCostSar;
    unitCostSar = cCostSar;
    shippingSar = 0;
    unitSellSar = cSellSar;
    unitSellYer = Number(catalogMatch.sell_yer || Math.round(cSellSar * rate));
    commissionSar = Number((cSellSar - cCostSar).toFixed(2));
    exchangeRateUsed = rate;
  } else if (req.body.red_price_sar !== undefined && sourceType === 'shein') {
    const p = calculateSheinPricing({
      redPrice: Number(req.body.red_price_sar),
      sourceCurrency: 'SAR',
      quantity,
      settingsOverride: settings,
    });
    redPriceSar = p.red_price_sar;
    commissionSar = p.commission_sar;
    shippingSar = p.shipping_sar;
    unitCostSar = p.unit_cost_sar;
    unitSellSar = p.unit_sell_sar;
    unitSellYer = p.unit_sell_yer;
    exchangeRateUsed = rate;
  } else if (req.body.unit_sell_sar !== undefined) {
    unitSellSar = Number(req.body.unit_sell_sar);
    if (req.body.unit_cost_sar !== undefined) {
      unitCostSar = Number(req.body.unit_cost_sar);
      redPriceSar = unitCostSar;
    }
    const lockedRate = existing.status !== 'quoted' && existing.exchange_rate_used ? Number(existing.exchange_rate_used) : rate;
    unitSellYer = Math.round(unitSellSar * lockedRate);
    commissionSar = Number((unitSellSar - unitCostSar - shippingSar).toFixed(2));
    exchangeRateUsed = lockedRate;
  }

  // P3-A4: Preserve locked unit_sell_yer & total_sell_yer on confirmed items when rate later changes!
  const totalSellSar = Number((unitSellSar * quantity).toFixed(2));
  const totalSellYer = Math.round(unitSellYer * quantity);
  const sortedAt = status === 'sorted' && !existing.sorted_at ? new Date().toISOString() : existing.sorted_at;

  db.prepare(`
    UPDATE order_items
    SET source_type=?, supplier_name=?, title=?, sku=?, size=?, color=?, quantity=?, batch_id=?, status=?,
        red_price_sar=?, commission_sar=?, shipping_sar=?, unit_cost_sar=?,
        unit_sell_sar=?, unit_sell_yer=?, total_sell_sar=?, total_sell_yer=?, exchange_rate_used=?,
        sorted_at=?, notes=?
    WHERE id=?
  `).run(
    sourceType, supplierName, title, sku, size, color, quantity, batchId, status,
    redPriceSar, commissionSar, shippingSar, unitCostSar,
    unitSellSar, unitSellYer, totalSellSar, totalSellYer, exchangeRateUsed,
    sortedAt, notes, id
  );

  if (status !== existing.status) {
    recordAuditLog({
      entityType: 'order_item',
      entityId: id,
      action: 'status_change',
      fromValue: existing.status,
      toValue: status,
      note: title,
    });
  } else if (unitSellSar !== existing.unit_sell_sar || quantity !== existing.quantity) {
    recordAuditLog({
      entityType: 'order_item',
      entityId: id,
      action: 'price_or_qty_change',
      fromValue: `${existing.unit_sell_sar}×${existing.quantity}`,
      toValue: `${unitSellSar}×${quantity}`,
      note: title,
    });
  }

  res.json(db.prepare('SELECT * FROM order_items WHERE id = ?').get(id));
});

app.delete('/api/order-items/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM order_items WHERE id = ?').get(id);
  db.prepare('DELETE FROM order_items WHERE id = ?').run(id);
  if (existing) {
    recordAuditLog({
      entityType: 'order_item',
      entityId: id,
      action: 'deleted',
      fromValue: existing.status,
      toValue: '',
      note: existing.title,
    });
  }
  res.json({ ok: true });
});

// ===================== WHOLESALER CATALOG =====================
app.get('/api/catalog', (req, res) => {
  res.json(db.prepare('SELECT * FROM catalog_items ORDER BY id DESC').all());
});

app.post('/api/catalog', upload.single('image'), requireSafeUpload(), (req, res) => {
  const b = req.body;
  const settings = getSettings();
  const rate = Number(settings.sar_to_yer_rate || 530);
  const costSar = Number(b.cost_sar || 0);
  const sellSar = Number(b.sell_sar || 0);
  const costYer = Number(b.cost_yer || Math.round(costSar * rate));
  const sellYer = Number(b.sell_yer || Math.round(sellSar * rate));
  const imageUrl = req.file ? `/uploads/${req.file.filename}` : b.image_url || '';

  const ins = db
    .prepare(`
      INSERT INTO catalog_items (title, category, supplier_name, supplier_phone, sku, cost_sar, sell_sar, cost_yer, sell_yer, image_url, keywords, in_stock)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `)
    .run(
      b.title || 'منتج جديد',
      b.category || 'أدوات منزلية',
      b.supplier_name || 'تاجر محلي',
      b.supplier_phone || '',
      b.sku || `PRD-${Date.now().toString().slice(-4)}`,
      costSar,
      sellSar,
      costYer,
      sellYer,
      imageUrl,
      b.keywords || ''
    );
  res.json(db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(ins.lastInsertRowid));
});

app.patch('/api/catalog/:id', upload.single('image'), requireSafeUpload(), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'منتج الكتالوج غير موجود' });
  const b = req.body || {};
  const settings = getSettings();
  const rate = Number(settings.sar_to_yer_rate || 530);
  const title = b.title !== undefined ? String(b.title).trim() || existing.title : existing.title;
  const category = b.category !== undefined ? String(b.category) : existing.category;
  const supplierName = b.supplier_name !== undefined ? String(b.supplier_name) : existing.supplier_name;
  const supplierPhone = b.supplier_phone !== undefined ? String(b.supplier_phone) : existing.supplier_phone;
  const sku = b.sku !== undefined ? String(b.sku) : existing.sku;
  const keywords = b.keywords !== undefined ? String(b.keywords) : existing.keywords;
  const costSar = b.cost_sar !== undefined ? Number(b.cost_sar || 0) : existing.cost_sar;
  const sellSar = b.sell_sar !== undefined ? Number(b.sell_sar || 0) : existing.sell_sar;
  const costYer = Math.round(costSar * rate);
  const sellYer = Math.round(sellSar * rate);
  const imageUrl = req.file ? `/uploads/${req.file.filename}` : b.image_url !== undefined ? String(b.image_url) : existing.image_url;

  db.prepare(`
    UPDATE catalog_items
    SET title=?, category=?, supplier_name=?, supplier_phone=?, sku=?, cost_sar=?, sell_sar=?, cost_yer=?, sell_yer=?, image_url=?, keywords=?
    WHERE id=?
  `).run(title, category, supplierName, supplierPhone, sku, costSar, sellSar, costYer, sellYer, imageUrl, keywords, id);
  res.json(db.prepare('SELECT * FROM catalog_items WHERE id = ?').get(id));
});

app.delete('/api/catalog/:id', (req, res) => {
  db.prepare('DELETE FROM catalog_items WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ===================== BATCHES (SHEIN & SUPPLIERS) =====================
app.get('/api/batches', (req, res) => {
  const settings = getSettings();
  const batches = db.prepare('SELECT * FROM batches ORDER BY id DESC').all();
  const enriched = batches.map((b) => {
    const items = db
      .prepare(`
        SELECT oi.*, c.name AS customer_name, c.phone AS customer_phone, c.bag_number
        FROM order_items oi
        JOIN customers c ON c.id = oi.customer_id
        WHERE oi.batch_id = ? AND oi.status NOT IN ('quoted', 'cancelled')
        ORDER BY oi.supplier_name, oi.id DESC
      `)
      .all(b.id);

    return {
      ...b,
      items,
      metrics: computeBatchMetrics(b, items, settings),
    };
  });
  res.json(enriched);
});

app.post('/api/batches', (req, res) => {
  const b = req.body;
  const ins = db
    .prepare('INSERT INTO batches (name, source_type, supplier_name, status, notes) VALUES (?, ?, ?, ?, ?)')
    .run(b.name || 'دفعة جديدة', b.source_type || 'shein', b.supplier_name || 'SHEIN', b.status || 'collecting', b.notes || '');
  const created = db.prepare('SELECT * FROM batches WHERE id = ?').get(ins.lastInsertRowid);
  recordAuditLog({
    entityType: 'batch',
    entityId: created.id,
    action: 'created',
    fromValue: '',
    toValue: created.status,
    note: created.name,
  });
  res.json(created);
});

app.patch('/api/batches/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM batches WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'الدفعة غير موجودة' });

  const name = req.body.name !== undefined ? String(req.body.name).trim() || existing.name : existing.name;
  const status = req.body.status ?? existing.status;
  const coupon = req.body.coupon_discount_sar !== undefined ? Number(req.body.coupon_discount_sar) : existing.coupon_discount_sar;
  const extraShip = req.body.extra_shipping_sar !== undefined ? Number(req.body.extra_shipping_sar) : existing.extra_shipping_sar;
  const notes = req.body.notes ?? existing.notes;

  db.prepare('UPDATE batches SET name = ?, status = ?, coupon_discount_sar = ?, extra_shipping_sar = ?, notes = ? WHERE id = ?')
    .run(name, status, coupon, extraShip, notes, id);

  if (status !== existing.status) {
    recordAuditLog({
      entityType: 'batch',
      entityId: id,
      action: 'status_change',
      fromValue: existing.status,
      toValue: status,
      note: name,
    });
  } else if (coupon !== existing.coupon_discount_sar || extraShip !== existing.extra_shipping_sar) {
    recordAuditLog({
      entityType: 'batch',
      entityId: id,
      action: 'financials_updated',
      fromValue: `coupon=${existing.coupon_discount_sar},ship=${existing.extra_shipping_sar}`,
      toValue: `coupon=${coupon},ship=${extraShip}`,
      note: name,
    });
  }

  // P3-A1: Propagate batch status to confirmed/active items ONLY — NEVER touch quoted or cancelled items!
  if (req.body.propagateStatus && ['ordered', 'shipping', 'arrived', 'completed'].includes(status)) {
    const nextItemStatus = status === 'completed' ? 'delivered' : status;
    if (status === 'completed') {
      db.prepare("UPDATE order_items SET status = 'delivered' WHERE batch_id = ? AND status NOT IN ('quoted','cancelled')")
        .run(id);
    } else {
      db.prepare("UPDATE order_items SET status = ? WHERE batch_id = ? AND status NOT IN ('quoted','sorted','delivered','cancelled')")
        .run(nextItemStatus, id);
    }
  }
  res.json(db.prepare('SELECT * FROM batches WHERE id = ?').get(id));
});

app.delete('/api/batches/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM batches WHERE id = ?').get(id);
  db.prepare('UPDATE order_items SET batch_id = NULL WHERE batch_id = ?').run(id);
  db.prepare('DELETE FROM batches WHERE id = ?').run(id);
  if (existing) {
    recordAuditLog({
      entityType: 'batch',
      entityId: id,
      action: 'deleted',
      fromValue: existing.status,
      toValue: '',
      note: existing.name,
    });
  }
  res.json({ ok: true });
});

// ===================== AUDIT LOGS & FINANCIAL REPORTS (P3-C2 & P3-C5) =====================
app.get('/api/audit-logs', (req, res) => {
  const entityType = String(req.query.entity_type || '').trim();
  const entityId = Number(req.query.entity_id || 0);
  const limit = Number(req.query.limit || 100);
  res.json(listAuditLogs({ entityType, entityId, limit }));
});

app.get('/api/reports', (req, res) => {
  const settings = getSettings();
  const customers = db.prepare('SELECT * FROM customers').all();
  const batches = db.prepare('SELECT * FROM batches ORDER BY id DESC').all();
  const items = db.prepare('SELECT * FROM order_items').all();
  const payments = db.prepare('SELECT * FROM payments').all();
  res.json(buildFinancialReports({ customers, batches, items, payments, settings }));
});

// ===================== ARRIVAL CAMERA BARCODE / SKU SORTER =====================
app.get('/api/sorter/lookup', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ matches: [] });
  const pattern = `%${q}%`;
  const rows = db
    .prepare(`
      SELECT oi.*, c.name AS customer_name, c.phone AS customer_phone, c.bag_number, c.city AS customer_city
      FROM order_items oi
      JOIN customers c ON c.id = oi.customer_id
      WHERE oi.status NOT IN ('quoted','cancelled')
        AND (LOWER(oi.sku) LIKE LOWER(?) OR LOWER(oi.title) LIKE LOWER(?) OR LOWER(oi.product_url) LIKE LOWER(?) OR LOWER(c.name) LIKE LOWER(?))
      ORDER BY CASE WHEN oi.status = 'arrived' THEN 0 WHEN oi.status = 'shipping' THEN 1 WHEN oi.status = 'ordered' THEN 2 ELSE 3 END, oi.id DESC
    `)
    .all(pattern, pattern, pattern, pattern);

  const enriched = rows.map((row) => {
    const summary = getCustomerSummary(row.customer_id);
    return { ...row, customer_totals: summary?.totals };
  });
  res.json({ query: q, matches: enriched });
});

app.post('/api/sorter/mark-sorted/:itemId', async (req, res) => {
  try {
    const itemId = Number(req.params.itemId);
    const notifyCustomer = Boolean(req.body?.notifyCustomer);
    const item = db.prepare('SELECT * FROM order_items WHERE id = ?').get(itemId);
    if (!item) return res.status(404).json({ error: 'القطعة غير موجودة' });

    db.prepare("UPDATE order_items SET status = 'sorted', sorted_at = datetime('now','localtime') WHERE id = ?").run(itemId);
    const summary = getCustomerSummary(item.customer_id);
    const settings = getSettings();

    let delivery = null;
    if (notifyCustomer && summary) {
      const msg = [
        `بشرى سارة يا ${summary.name} 🎉🌸`,
        `وصلت طلبيتك وتم فرزها ووضعها في الكيس رقم *#${summary.bag_number}* ✅`,
        `🛍️ القطعة: ${item.title}${item.size ? ` (مقاس ${item.size})` : ''}`,
        `💳 إجمالي المتبقي عليكِ: *${formatDualPrice(summary.totals.remaining_sar, summary.totals.remaining_yer, settings)}*`,
        `\nتواصلي معنا لتنسيق الاستلام أو التوصيل ✨`,
      ].join('\n');
      delivery = await whatsappManager.sendMessage(summary, msg, { isAi: false });
    }

    res.json({ ok: true, item: db.prepare('SELECT * FROM order_items WHERE id = ?').get(itemId), customer: summary, delivery });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ===================== SETTINGS, SECURITY PAIRING & DEMO CONTROLS =====================
app.get('/api/settings', (req, res) => {
  res.json(getPublicSettings());
});

app.put('/api/settings', (req, res) => {
  updateSettings(req.body || {});
  res.json(getPublicSettings());
});

function requireLoopbackAdmin(req, res, next) {
  const remoteIp = req.socket?.remoteAddress || req.ip || '';
  if (!isLoopbackAddress(remoteIp)) {
    return res.status(403).json({ error: 'إدارة رمز الاقتران متاحة فقط من نفس جهاز الكمبيوتر المحلي.' });
  }
  return next();
}

app.get('/api/security/pairing', requireLoopbackAdmin, (_req, res) => {
  const settings = getSettings();
  res.json({
    enableLanAccess: settings.enable_lan_access === '1' || process.env.WASITA_LAN === '1',
    enforcePairingToken: settings.enforce_pairing_token === '1',
    hasPairingToken: Boolean(settings.server_pairing_token),
    pairingToken: settings.server_pairing_token || '',
    lanUrls: whatsappManager.getStatus().lanUrls || [],
  });
});

app.post('/api/security/pairing/rotate', requireLoopbackAdmin, (_req, res) => {
  const token = generatePairingToken();
  updateSettings({ server_pairing_token: token }, { internal: true });
  res.json({ ok: true, pairingToken: token, hasPairingToken: true });
});

app.post('/api/security/pairing/revoke', requireLoopbackAdmin, (_req, res) => {
  updateSettings({ server_pairing_token: '', enable_lan_access: '0', enforce_pairing_token: '0' }, { internal: true });
  res.json({ ok: true, pairingToken: '', hasPairingToken: false, enableLanAccess: false });
});

app.post('/api/security/lan-toggle', requireLoopbackAdmin, (req, res) => {
  const enable = Boolean(req.body?.enable);
  const current = getSettings();
  let token = String(current.server_pairing_token || '').trim();
  if (enable && !token) {
    token = generatePairingToken();
  }
  updateSettings(
    {
      enable_lan_access: enable ? '1' : '0',
      server_pairing_token: token,
    },
    { internal: true }
  );
  res.json({
    ok: true,
    enableLanAccess: enable,
    pairingToken: token,
    hasPairingToken: Boolean(token),
    restartHint: enable ? 'لبدء الاستماع على الشبكة المحلية أعيدي تشغيل البرنامج على الكمبيوتر.' : '',
  });
});

app.post('/api/demo/clear', (req, res) => {
  clearDemoData();
  res.json({ ok: true });
});

app.post('/api/store/reset', (req, res) => {
  resetAllStoreData();
  res.json({ ok: true });
});

// ===================== BACKUP & RESTORE =====================
app.get('/api/backup/export', (req, res) => {
  try {
    const backup = exportFullBackup();
    if (req.query.download === '1' || req.query.download === 'true') {
      const dateTag = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Disposition', `attachment; filename="my-smart-store-backup-${dateTag}.json"`);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.send(JSON.stringify(backup));
    }
    res.json(backup);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post(
  '/api/backup/restore',
  backupUpload.single('file'),
  requireSafeUpload({ allowJsonBackup: true }),
  (req, res) => {
    try {
      let payload = null;
      if (req.file) {
        payload = JSON.parse(req.file.buffer.toString('utf8'));
      } else if (req.body?.backup) {
        payload = typeof req.body.backup === 'string' ? JSON.parse(req.body.backup) : req.body.backup;
      } else if (req.body && (req.body.data || req.body.format === 'my-smart-store-backup')) {
        payload = req.body;
      }

      if (!payload) {
        return res.status(400).json({ error: 'لم يتم إرفاق ملف نسخة احتياطية صالح' });
      }

      const previewOnly = req.body?.previewOnly === true || req.body?.previewOnly === 'true';
      if (previewOnly) {
        const summary = summarizeBackupPayload(payload);
        return res.json({ ok: true, preview: true, ...summary });
      }

      const mode = req.body?.mode === 'merge' ? 'merge' : 'replace';
      const restoreSettings = !(req.body?.restoreSettings === false || req.body?.restoreSettings === 'false');
      const result = restoreFullBackup(payload, { mode, restoreSettings });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message || 'تعذر استعادة النسخة الاحتياطية' });
    }
  }
);

app.get('/api/backup/auto-list', (req, res) => {
  try {
    res.json({ ok: true, backups: listServerAutoBackups() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Serve built React frontend
const distDir = path.join(ROOT_DIR, 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

export function startServer(port = Number(process.env.PORT || 3456), host) {
  const settings = getSettings();
  const lanEnabled = settings.enable_lan_access === '1' || process.env.WASITA_LAN === '1';
  // P4-1: Default to local loopback 127.0.0.1 unless LAN access or explicit host is enabled!
  const effectiveHost = host || process.env.WASITA_HOST || (lanEnabled ? '0.0.0.0' : '127.0.0.1');
  if (lanEnabled && !settings.server_pairing_token) {
    updateSettings({ server_pairing_token: generatePairingToken() }, { internal: true });
  }
  return new Promise((resolve, reject) => {
    const server = app.listen(port, effectiveHost, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const actualHost = typeof addr === 'object' && addr ? addr.address : effectiveHost;
      console.log(`\n================================================`);
      console.log(`  🌸 تطبيق متجري الذكي يعمل الآن!`);
      console.log(`  🌐 على الكمبيوتر: http://127.0.0.1:${actualPort} (الاستماع: ${actualHost})`);
      console.log(`================================================\n`);

      // P1-C3: Auto-connect WhatsApp on startup if a registered session exists
      whatsappManager.autoResumeIfSessionExists().catch(() => {});

      // P1-F3: Create daily internal auto-backup (retaining latest 7)
      try {
        saveServerAutoBackup({ kind: 'daily' });
      } catch {
        // ignore non-fatal initial auto-backup error
      }
      const dailyTimer = setInterval(() => {
        try {
          saveServerAutoBackup({ kind: 'daily' });
        } catch {
          // ignore
        }
      }, 12 * 60 * 60 * 1000);
      dailyTimer.unref?.();

      resolve({ server, port: actualPort, host: actualHost });
    });
    server.on('error', reject);
  });
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT_DIR, 'server', 'index.mjs');
if (isDirectRun) {
  startServer();
}
