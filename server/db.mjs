import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.WASITA_DATA_DIR || path.join(ROOT_DIR, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const WA_AUTH_DIR = path.join(DATA_DIR, 'wa-auth');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(WA_AUTH_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'wasita.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE NOT NULL,
  jid TEXT,
  name TEXT NOT NULL,
  bag_number INTEGER UNIQUE,
  city TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  ai_enabled INTEGER DEFAULT 1,
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS catalog_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT DEFAULT 'أدوات منزلية',
  supplier_name TEXT DEFAULT 'تاجر محلي',
  supplier_phone TEXT DEFAULT '',
  sku TEXT DEFAULT '',
  cost_sar REAL DEFAULT 0,
  sell_sar REAL DEFAULT 0,
  cost_yer REAL DEFAULT 0,
  sell_yer REAL DEFAULT 0,
  image_url TEXT DEFAULT '',
  keywords TEXT DEFAULT '',
  in_stock INTEGER DEFAULT 1,
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  source_type TEXT DEFAULT 'shein',
  supplier_name TEXT DEFAULT 'SHEIN',
  status TEXT DEFAULT 'collecting',
  coupon_discount_sar REAL DEFAULT 0,
  extra_shipping_sar REAL DEFAULT 0,
  notes TEXT DEFAULT '',
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
  source_type TEXT DEFAULT 'shein',
  supplier_name TEXT DEFAULT 'SHEIN',
  title TEXT NOT NULL,
  sku TEXT DEFAULT '',
  product_url TEXT DEFAULT '',
  image_url TEXT DEFAULT '',
  size TEXT DEFAULT '',
  color TEXT DEFAULT '',
  quantity INTEGER DEFAULT 1,
  original_price_sar REAL DEFAULT 0,
  red_price_sar REAL DEFAULT 0,
  commission_sar REAL DEFAULT 0,
  shipping_sar REAL DEFAULT 0,
  unit_cost_sar REAL DEFAULT 0,
  unit_sell_sar REAL DEFAULT 0,
  unit_sell_yer REAL DEFAULT 0,
  total_sell_sar REAL DEFAULT 0,
  total_sell_yer REAL DEFAULT 0,
  status TEXT DEFAULT 'confirmed',
  sorted_at TEXT,
  notes TEXT DEFAULT '',
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount_sar REAL DEFAULT 0,
  amount_yer REAL DEFAULT 0,
  currency TEXT DEFAULT 'SAR',
  method TEXT DEFAULT 'كريمي',
  note TEXT DEFAULT '',
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  body TEXT DEFAULT '',
  media_url TEXT DEFAULT '',
  media_type TEXT DEFAULT 'text',
  media_name TEXT DEFAULT '',
  media_mime TEXT DEFAULT '',
  wa_msg_id TEXT DEFAULT '',
  wa_timestamp INTEGER DEFAULT 0,
  is_deleted_remote INTEGER DEFAULT 0,
  deleted_at TEXT DEFAULT '',
  is_edited INTEGER DEFAULT 0,
  original_body TEXT DEFAULT '',
  edit_history_json TEXT DEFAULT '',
  is_history INTEGER DEFAULT 0,
  ai_analysis_json TEXT DEFAULT '',
  status TEXT DEFAULT 'received',
  is_ai INTEGER DEFAULT 0,
  is_demo INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
`);

function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

ensureColumn('customers', 'contact_type', "TEXT DEFAULT 'customer'");
ensureColumn('customers', 'classification_source', "TEXT DEFAULT 'auto'");
ensureColumn('messages', 'media_name', "TEXT DEFAULT ''");
ensureColumn('messages', 'media_mime', "TEXT DEFAULT ''");
ensureColumn('messages', 'wa_msg_id', "TEXT DEFAULT ''");
ensureColumn('messages', 'wa_timestamp', 'INTEGER DEFAULT 0');
ensureColumn('messages', 'is_deleted_remote', 'INTEGER DEFAULT 0');
ensureColumn('messages', 'deleted_at', "TEXT DEFAULT ''");
ensureColumn('messages', 'is_edited', 'INTEGER DEFAULT 0');
ensureColumn('messages', 'original_body', "TEXT DEFAULT ''");
ensureColumn('messages', 'edit_history_json', "TEXT DEFAULT ''");
ensureColumn('messages', 'is_history', 'INTEGER DEFAULT 0');

db.exec('CREATE INDEX IF NOT EXISTS idx_messages_wa_msg_id ON messages(wa_msg_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_customer_id ON messages(customer_id);');
db.exec('CREATE INDEX IF NOT EXISTS idx_customers_contact_type ON customers(contact_type);');

export const DEFAULT_SETTINGS = {
  store_name: 'متجري الذكي',
  sar_to_yer_rate: '530',
  usd_to_sar_rate: '3.75',
  shein_commission_type: 'percent',
  shein_commission_value: '15',
  shein_shipping_per_item_sar: '8',
  round_yer_to: '100',
  default_display_currency: 'BOTH',
  bot_mode: 'approve', // 'auto' | 'approve' | 'manual'
  whatsapp_provider: 'baileys', // 'baileys' | 'cloud_api'
  whatsapp_cloud_token: '',
  whatsapp_cloud_phone_id: '',
  whatsapp_cloud_verify_token: 'my_smart_store_verify',
  gemini_api_key: '',
  gemini_model: 'gemini-helium',
  bot_greeting:
    'أهلاً بكِ يا غالية 🌸 أرسلي لي صورة أو رابط المنتج من شي إن (أو أي منتج منزلي أو تجميل) مع المقاس المطلوب، وسأحسب لكِ السعر النهائي بالريال السعودي واليمني فوراً.',
};

const insertSettingStmt = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  insertSettingStmt.run(k, String(v));
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = { ...DEFAULT_SETTINGS };
  for (const r of rows) map[r.key] = r.value;
  return map;
}

export function updateSettings(updates) {
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [k, v] of Object.entries(updates)) {
    if (v !== undefined && v !== null) {
      stmt.run(k, String(v));
    }
  }
  return getSettings();
}

export function normalizePhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/@.*$/, '').replace(/\D+/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits;
}

export function formatLocalDateTime(tsMs) {
  const d = tsMs && Number(tsMs) > 0 ? new Date(Number(tsMs)) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toISOString().replace('T', ' ').slice(0, 19);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function getNextBagNumber() {
  const row = db.prepare('SELECT COALESCE(MAX(bag_number), 0) AS max_bag FROM customers').get();
  return Number(row?.max_bag || 0) + 1;
}

export function getKnownSupplierPhones() {
  const catRows = db.prepare("SELECT DISTINCT supplier_phone FROM catalog_items WHERE supplier_phone != ''").all();
  const custRows = db.prepare("SELECT phone FROM customers WHERE contact_type = 'supplier'").all();
  return [
    ...catRows.map((r) => normalizePhone(r.supplier_phone)),
    ...custRows.map((r) => normalizePhone(r.phone)),
  ].filter(Boolean);
}

export function findOrCreateCustomer({ phone, jid, name, contactType = 'customer', classificationSource = 'auto' }) {
  const cleanPhone = normalizePhone(phone || jid);
  let customer = cleanPhone ? db.prepare('SELECT * FROM customers WHERE phone = ?').get(cleanPhone) : null;
  if (!customer && jid) {
    customer = db.prepare('SELECT * FROM customers WHERE jid = ?').get(jid);
  }
  const cType = ['customer', 'supplier', 'other'].includes(contactType) ? contactType : 'customer';
  if (!customer) {
    const bagNumber = cType === 'customer' ? getNextBagNumber() : null;
    const defaultLabel =
      cType === 'supplier' ? `تاجر ${cleanPhone || ''}`.trim() : cType === 'other' ? `محادثة ${cleanPhone || ''}`.trim() : `زبونة #${bagNumber}`;
    const displayName = name?.trim() || defaultLabel;
    const aiEnabled = cType === 'customer' ? 1 : 0;
    const res = db
      .prepare('INSERT INTO customers (phone, jid, name, bag_number, ai_enabled, contact_type, classification_source) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        cleanPhone || String(jid || `c_${Date.now()}`),
        jid || `${cleanPhone}@s.whatsapp.net`,
        displayName,
        bagNumber,
        aiEnabled,
        cType,
        classificationSource
      );
    customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(res.lastInsertRowid);
  } else {
    const updates = [];
    const params = [];
    if (name && name.trim() && (customer.name.startsWith('زبونة #') || customer.name.startsWith('تاجر ') || customer.name.startsWith('محادثة ') || customer.name === customer.phone)) {
      updates.push('name = ?');
      params.push(name.trim());
    }
    if (jid && (!customer.jid || (customer.jid.endsWith('@lid') && jid.endsWith('@s.whatsapp.net')))) {
      updates.push('jid = ?');
      params.push(jid);
    }
    if (updates.length > 0) {
      updates.push("updated_at = datetime('now','localtime')");
      params.push(customer.id);
      db.prepare(`UPDATE customers SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customer.id);
    }
  }
  return customer;
}

export function reclassifyContact(customerId, nextType, source = 'manual') {
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!existing) return null;
  if (!['customer', 'supplier', 'other'].includes(nextType)) return existing;
  if (source === 'auto' && existing.classification_source === 'manual') return existing;

  let bagNumber = existing.bag_number;
  let aiEnabled = existing.ai_enabled;

  if (nextType === 'customer') {
    if (!bagNumber) bagNumber = getNextBagNumber();
    if (source === 'manual') aiEnabled = 1;
  } else {
    aiEnabled = 0;
    const hasOrders = Number(
      db.prepare("SELECT COUNT(*) AS c FROM order_items WHERE customer_id = ? AND status != 'cancelled'").get(customerId)?.c || 0
    );
    if (hasOrders === 0) bagNumber = null;
  }

  db.prepare(`
    UPDATE customers
    SET contact_type = ?, classification_source = ?, bag_number = ?, ai_enabled = ?, updated_at = datetime('now','localtime')
    WHERE id = ?
  `).run(nextType, source, bagNumber, aiEnabled, customerId);

  return db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
}

export function findMessageByWaId(waMsgId) {
  if (!waMsgId) return null;
  return db.prepare('SELECT * FROM messages WHERE wa_msg_id = ? ORDER BY id DESC LIMIT 1').get(String(waMsgId));
}

export function archiveMessage({
  customerId,
  direction = 'in',
  body = '',
  mediaUrl = '',
  mediaType = 'text',
  mediaName = '',
  mediaMime = '',
  waMsgId = '',
  waTimestamp = 0,
  aiAnalysisJson = '',
  status = 'received',
  isAi = 0,
  isHistory = 0,
  createdAt = '',
}) {
  if (waMsgId) {
    const existing = findMessageByWaId(waMsgId);
    if (existing) {
      return { message: existing, inserted: false };
    }
  }
  const tsStr = createdAt || formatLocalDateTime(waTimestamp);
  const ins = db
    .prepare(`
      INSERT INTO messages (
        customer_id, direction, body, media_url, media_type, media_name, media_mime,
        wa_msg_id, wa_timestamp, is_history, ai_analysis_json, status, is_ai, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      customerId,
      direction,
      body || '',
      mediaUrl || '',
      mediaType || 'text',
      mediaName || '',
      mediaMime || '',
      waMsgId || '',
      Number(waTimestamp || 0),
      isHistory ? 1 : 0,
      aiAnalysisJson || '',
      status,
      isAi ? 1 : 0,
      tsStr
    );
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(ins.lastInsertRowid);
  return { message: row, inserted: true };
}

export function markMessageRevoked(waMsgId) {
  if (!waMsgId) return null;
  const existing = findMessageByWaId(waMsgId);
  if (!existing) return null;
  if (!existing.is_deleted_remote) {
    db.prepare("UPDATE messages SET is_deleted_remote = 1, deleted_at = datetime('now','localtime') WHERE id = ?").run(existing.id);
  }
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(existing.id);
}

export function markMessageEdited(waMsgId, newBody) {
  if (!waMsgId) return null;
  const existing = findMessageByWaId(waMsgId);
  if (!existing) return null;
  const cleanNew = String(newBody || '').trim();
  if (!cleanNew || cleanNew === existing.body) return existing;

  let history = [];
  try {
    if (existing.edit_history_json) history = JSON.parse(existing.edit_history_json);
  } catch {
    history = [];
  }
  history.push({ body: existing.body, edited_at: formatLocalDateTime(Date.now()) });
  const originalBody = existing.original_body || existing.body;

  db.prepare(`
    UPDATE messages
    SET body = ?, is_edited = 1, original_body = ?, edit_history_json = ?
    WHERE id = ?
  `).run(cleanNew, originalBody, JSON.stringify(history), existing.id);

  return db.prepare('SELECT * FROM messages WHERE id = ?').get(existing.id);
}

export function getActiveBatch(sourceType = 'shein', supplierName = 'SHEIN') {
  let batch = db
    .prepare("SELECT * FROM batches WHERE source_type = ? AND status = 'collecting' ORDER BY id DESC LIMIT 1")
    .get(sourceType);
  if (!batch) {
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM batches').get();
    const num = Number(countRow?.c || 0) + 1;
    const title = sourceType === 'shein' ? `دفعة شي إن #${num}` : `دفعة ${supplierName} #${num}`;
    const res = db
      .prepare('INSERT INTO batches (name, source_type, supplier_name, status) VALUES (?, ?, ?, ?)')
      .run(title, sourceType, supplierName, 'collecting');
    batch = db.prepare('SELECT * FROM batches WHERE id = ?').get(res.lastInsertRowid);
  }
  return batch;
}

export function getCustomerSummary(customerId) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) return null;

  const items = db
    .prepare("SELECT * FROM order_items WHERE customer_id = ? AND status != 'cancelled' ORDER BY id DESC")
    .all(customerId);

  const payments = db
    .prepare('SELECT * FROM payments WHERE customer_id = ? ORDER BY id DESC')
    .all(customerId);

  const settings = getSettings();
  const rate = Number(settings.sar_to_yer_rate || 530);

  let totalSar = 0;
  let totalYer = 0;
  let confirmedCount = 0;
  let sortedCount = 0;
  for (const it of items) {
    if (it.status !== 'quoted') {
      totalSar += Number(it.total_sell_sar || 0);
      totalYer += Number(it.total_sell_yer || 0);
      confirmedCount += Number(it.quantity || 1);
      if (it.status === 'sorted' || it.status === 'delivered') {
        sortedCount += Number(it.quantity || 1);
      }
    }
  }

  let paidSar = 0;
  let paidYer = 0;
  for (const p of payments) {
    paidSar += Number(p.amount_sar || 0);
    paidYer += Number(p.amount_yer || 0);
  }

  const remainingSar = Math.max(0, Number((totalSar - paidSar).toFixed(2)));
  const remainingYer = Math.max(0, Math.round(totalYer - paidYer));

  return {
    ...customer,
    items,
    payments,
    totals: {
      confirmed_count: confirmedCount,
      sorted_count: sortedCount,
      total_sar: Number(totalSar.toFixed(2)),
      total_yer: Math.round(totalYer),
      paid_sar: Number(paidSar.toFixed(2)),
      paid_yer: Math.round(paidYer),
      remaining_sar: remainingSar,
      remaining_yer: remainingYer,
      sar_to_yer_rate: rate,
    },
  };
}

export function seedDemoDataIfEmpty() {
  // Production mode: start clean with zero fake customers, messages, or orders.
}

export function clearDemoData() {
  db.exec('DELETE FROM messages WHERE is_demo = 1;');
  db.exec('DELETE FROM payments WHERE is_demo = 1;');
  db.exec('DELETE FROM order_items WHERE is_demo = 1;');
  db.exec('DELETE FROM catalog_items WHERE is_demo = 1;');
  db.exec('DELETE FROM batches WHERE is_demo = 1;');
  db.exec('DELETE FROM customers WHERE is_demo = 1;');
}

export function resetAllStoreData() {
  db.exec('DELETE FROM messages;');
  db.exec('DELETE FROM payments;');
  db.exec('DELETE FROM order_items;');
  db.exec('DELETE FROM catalog_items;');
  db.exec('DELETE FROM batches;');
  db.exec('DELETE FROM customers;');
  try {
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('customers','catalog_items','batches','order_items','payments','messages');");
  } catch {
    // sqlite_sequence may not exist yet
  }
}

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
};

function sanitizeBackupFilename(name) {
  const base = path.basename(String(name || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') return '';
  return base;
}

function extractLocalMediaFilename(url) {
  if (!url) return '';
  const clean = String(url).split('?')[0].trim();
  if (clean.startsWith('/uploads/')) {
    return sanitizeBackupFilename(clean.slice('/uploads/'.length));
  }
  const waMatch = clean.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\/wa\/media\/(.+)$/);
  if (waMatch) {
    return sanitizeBackupFilename(waMatch[1]);
  }
  return '';
}

function normalizeBackupData(payload) {
  const raw = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
  if (!raw || typeof raw !== 'object') {
    throw new Error('صيغة ملف النسخة الاحتياطية غير صالحة');
  }
  const customers = Array.isArray(raw.customers) ? raw.customers : [];
  const catalog_items = Array.isArray(raw.catalog_items)
    ? raw.catalog_items
    : Array.isArray(raw.catalog)
    ? raw.catalog
    : [];
  const batches = Array.isArray(raw.batches) ? raw.batches : [];
  const order_items = Array.isArray(raw.order_items)
    ? raw.order_items
    : Array.isArray(raw.items)
    ? raw.items
    : [];
  const payments = Array.isArray(raw.payments) ? raw.payments : [];
  const messages = Array.isArray(raw.messages) ? raw.messages : [];
  const settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : null;

  const hasValidHeader =
    payload?.format === 'my-smart-store-backup' ||
    Array.isArray(raw.customers) ||
    Array.isArray(raw.messages) ||
    Array.isArray(raw.order_items) ||
    Array.isArray(raw.items);

  if (!hasValidHeader) {
    throw new Error('الملف لا يحتوي على بيانات متجر صالحة');
  }

  return {
    settings,
    customers,
    catalog_items,
    batches,
    order_items,
    payments,
    messages,
  };
}

export function summarizeBackupPayload(payload) {
  const data = normalizeBackupData(payload);
  const mediaFiles = Array.isArray(payload?.mediaFiles) ? payload.mediaFiles : [];
  return {
    format: payload?.format || 'my-smart-store-backup',
    version: Number(payload?.version || 1),
    exportedAt: payload?.exportedAt || '',
    source: payload?.source || 'unknown',
    counts: {
      customers: data.customers.length,
      catalog_items: data.catalog_items.length,
      batches: data.batches.length,
      order_items: data.order_items.length,
      payments: data.payments.length,
      messages: data.messages.length,
      mediaFiles: mediaFiles.length,
      hasSettings: Boolean(data.settings),
    },
  };
}

export function exportFullBackup() {
  const settings = getSettings();
  const customers = db.prepare('SELECT * FROM customers ORDER BY id ASC').all();
  const catalog_items = db.prepare('SELECT * FROM catalog_items ORDER BY id ASC').all();
  const batches = db.prepare('SELECT * FROM batches ORDER BY id ASC').all();
  const order_items = db.prepare('SELECT * FROM order_items ORDER BY id ASC').all();
  const payments = db.prepare('SELECT * FROM payments ORDER BY id ASC').all();
  const messages = db.prepare('SELECT * FROM messages ORDER BY id ASC').all();

  const fileMimeHint = new Map();
  const referencedNames = new Set();

  for (const m of messages) {
    const fn = extractLocalMediaFilename(m.media_url);
    if (fn) {
      referencedNames.add(fn);
      if (m.media_mime) fileMimeHint.set(fn, m.media_mime);
    }
  }
  for (const it of order_items) {
    const fn = extractLocalMediaFilename(it.image_url);
    if (fn) referencedNames.add(fn);
  }
  for (const ci of catalog_items) {
    const fn = extractLocalMediaFilename(ci.image_url);
    if (fn) referencedNames.add(fn);
  }

  try {
    for (const entry of fs.readdirSync(UPLOADS_DIR)) {
      if (!entry.startsWith('.')) referencedNames.add(entry);
    }
  } catch {
    // uploads dir optional
  }

  const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 45 * 1024 * 1024;
  let totalEncodedBytes = 0;
  const mediaFiles = [];

  for (const rawName of referencedNames) {
    const fname = sanitizeBackupFilename(rawName);
    if (!fname) continue;
    const fullPath = path.join(UPLOADS_DIR, fname);
    if (!fs.existsSync(fullPath)) continue;
    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SINGLE_FILE_BYTES) continue;
    if (totalEncodedBytes + stat.size > MAX_TOTAL_BYTES) break;
    try {
      const buf = fs.readFileSync(fullPath);
      totalEncodedBytes += buf.length;
      const ext = path.extname(fname).toLowerCase();
      mediaFiles.push({
        filename: fname,
        mime: fileMimeHint.get(fname) || MIME_BY_EXT[ext] || 'application/octet-stream',
        size: buf.length,
        base64: buf.toString('base64'),
      });
    } catch {
      // skip unreadable file
    }
  }

  return {
    format: 'my-smart-store-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    source: 'server',
    counts: {
      customers: customers.length,
      catalog_items: catalog_items.length,
      batches: batches.length,
      order_items: order_items.length,
      payments: payments.length,
      messages: messages.length,
      mediaFiles: mediaFiles.length,
    },
    data: {
      settings,
      customers,
      catalog_items,
      batches,
      order_items,
      payments,
      messages,
    },
    mediaFiles,
  };
}

export function restoreFullBackup(payload, options = {}) {
  const mode = options.mode === 'merge' ? 'merge' : 'replace';
  const restoreSettings = options.restoreSettings !== false;
  const data = normalizeBackupData(payload);
  const mediaFiles = Array.isArray(payload?.mediaFiles) ? payload.mediaFiles : [];

  const restoredMediaMap = new Map();
  let mediaRestored = 0;

  for (const mf of mediaFiles) {
    const safeName = sanitizeBackupFilename(mf?.filename);
    if (!safeName || !mf?.base64) continue;
    let b64 = String(mf.base64).trim();
    const idx = b64.indexOf(';base64,');
    if (idx >= 0) b64 = b64.slice(idx + 8);
    try {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length > 0 && buf.length <= 25 * 1024 * 1024) {
        fs.writeFileSync(path.join(UPLOADS_DIR, safeName), buf);
        restoredMediaMap.set(safeName, `/uploads/${safeName}`);
        mediaRestored++;
      }
    } catch {
      // skip invalid media entry
    }
  }

  const remapMediaUrl = (rawUrl) => {
    const url = String(rawUrl || '').trim();
    if (!url) return '';
    if (url.startsWith('data:')) return url;
    const fname = extractLocalMediaFilename(url);
    if (fname) {
      if (restoredMediaMap.has(fname)) return restoredMediaMap.get(fname);
      if (fs.existsSync(path.join(UPLOADS_DIR, fname))) return `/uploads/${fname}`;
    }
    return url;
  };

  const stats = {
    customers: 0,
    catalog_items: 0,
    batches: 0,
    order_items: 0,
    payments: 0,
    messages: 0,
    mediaRestored,
  };

  db.exec('BEGIN');
  try {
    if (restoreSettings && data.settings) {
      updateSettings(data.settings);
    }

    if (mode === 'replace') {
      resetAllStoreData();

      const customerIdSet = new Set();
      const usedBagNumbers = new Set();
      const insertCustomer = db.prepare(`
        INSERT INTO customers (id, phone, jid, name, bag_number, city, notes, ai_enabled, is_demo, created_at, updated_at, contact_type, classification_source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const c of data.customers) {
        const id = Number(c.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        const cType = ['customer', 'supplier', 'other'].includes(c.contact_type) ? c.contact_type : 'customer';
        let bagNum = c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0 ? Number(c.bag_number) : null;
        if (bagNum !== null && usedBagNumbers.has(bagNum)) {
          bagNum = getNextBagNumber();
        }
        if (bagNum !== null) usedBagNumbers.add(bagNum);
        const cleanPhone = normalizePhone(c.phone || '') || String(c.phone || `restored_${id}`);
        insertCustomer.run(
          id,
          cleanPhone,
          c.jid || null,
          String(c.name || `جهة #${id}`),
          bagNum,
          String(c.city || ''),
          String(c.notes || ''),
          c.ai_enabled !== undefined ? Number(c.ai_enabled) : cType === 'customer' ? 1 : 0,
          Number(c.is_demo || 0),
          c.created_at || formatLocalDateTime(),
          c.updated_at || formatLocalDateTime(),
          cType,
          c.classification_source === 'manual' ? 'manual' : 'auto'
        );
        customerIdSet.add(id);
        stats.customers++;
      }

      const insertCatalog = db.prepare(`
        INSERT INTO catalog_items (id, title, category, supplier_name, supplier_phone, sku, cost_sar, sell_sar, cost_yer, sell_yer, image_url, keywords, in_stock, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const ci of data.catalog_items) {
        const id = Number(ci.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        insertCatalog.run(
          id,
          String(ci.title || 'منتج'),
          String(ci.category || 'أدوات منزلية'),
          String(ci.supplier_name || 'تاجر محلي'),
          String(ci.supplier_phone || ''),
          String(ci.sku || ''),
          Number(ci.cost_sar || 0),
          Number(ci.sell_sar || 0),
          Number(ci.cost_yer || 0),
          Number(ci.sell_yer || 0),
          remapMediaUrl(ci.image_url),
          String(ci.keywords || ''),
          ci.in_stock !== undefined ? Number(ci.in_stock) : 1,
          Number(ci.is_demo || 0),
          ci.created_at || formatLocalDateTime()
        );
        stats.catalog_items++;
      }

      const batchIdSet = new Set();
      const insertBatch = db.prepare(`
        INSERT INTO batches (id, name, source_type, supplier_name, status, coupon_discount_sar, extra_shipping_sar, notes, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const b of data.batches) {
        const id = Number(b.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        insertBatch.run(
          id,
          String(b.name || `دفعة #${id}`),
          String(b.source_type || 'shein'),
          String(b.supplier_name || 'SHEIN'),
          String(b.status || 'collecting'),
          Number(b.coupon_discount_sar || 0),
          Number(b.extra_shipping_sar || 0),
          String(b.notes || ''),
          Number(b.is_demo || 0),
          b.created_at || formatLocalDateTime()
        );
        batchIdSet.add(id);
        stats.batches++;
      }

      const insertOrderItem = db.prepare(`
        INSERT INTO order_items (id, customer_id, batch_id, source_type, supplier_name, title, sku, product_url, image_url, size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar, unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status, sorted_at, notes, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const oi of data.order_items) {
        const id = Number(oi.id);
        const custId = Number(oi.customer_id);
        if (!Number.isFinite(id) || id <= 0 || !customerIdSet.has(custId)) continue;
        const batchId = oi.batch_id && batchIdSet.has(Number(oi.batch_id)) ? Number(oi.batch_id) : null;
        insertOrderItem.run(
          id,
          custId,
          batchId,
          String(oi.source_type || 'shein'),
          String(oi.supplier_name || 'SHEIN'),
          String(oi.title || 'طلب'),
          String(oi.sku || ''),
          String(oi.product_url || ''),
          remapMediaUrl(oi.image_url),
          String(oi.size || ''),
          String(oi.color || ''),
          Math.max(1, Number(oi.quantity || 1)),
          Number(oi.original_price_sar || 0),
          Number(oi.red_price_sar || 0),
          Number(oi.commission_sar || 0),
          Number(oi.shipping_sar || 0),
          Number(oi.unit_cost_sar || 0),
          Number(oi.unit_sell_sar || 0),
          Number(oi.unit_sell_yer || 0),
          Number(oi.total_sell_sar || 0),
          Number(oi.total_sell_yer || 0),
          String(oi.status || 'confirmed'),
          oi.sorted_at || null,
          String(oi.notes || ''),
          Number(oi.is_demo || 0),
          oi.created_at || formatLocalDateTime()
        );
        stats.order_items++;
      }

      const insertPayment = db.prepare(`
        INSERT INTO payments (id, customer_id, amount_sar, amount_yer, currency, method, note, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of data.payments) {
        const id = Number(p.id);
        const custId = Number(p.customer_id);
        if (!Number.isFinite(id) || id <= 0 || !customerIdSet.has(custId)) continue;
        insertPayment.run(
          id,
          custId,
          Number(p.amount_sar || 0),
          Number(p.amount_yer || 0),
          String(p.currency || 'SAR'),
          String(p.method || 'كريمي'),
          String(p.note || ''),
          Number(p.is_demo || 0),
          p.created_at || formatLocalDateTime()
        );
        stats.payments++;
      }

      const insertMessage = db.prepare(`
        INSERT INTO messages (id, customer_id, direction, body, media_url, media_type, media_name, media_mime, wa_msg_id, wa_timestamp, is_deleted_remote, deleted_at, is_edited, original_body, edit_history_json, is_history, ai_analysis_json, status, is_ai, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of data.messages) {
        const id = Number(m.id);
        const custId = Number(m.customer_id);
        if (!Number.isFinite(id) || id <= 0 || !customerIdSet.has(custId)) continue;
        insertMessage.run(
          id,
          custId,
          m.direction === 'out' ? 'out' : 'in',
          String(m.body || ''),
          remapMediaUrl(m.media_url),
          String(m.media_type || 'text'),
          String(m.media_name || ''),
          String(m.media_mime || ''),
          String(m.wa_msg_id || ''),
          Number(m.wa_timestamp || 0),
          Number(m.is_deleted_remote || 0),
          String(m.deleted_at || ''),
          Number(m.is_edited || 0),
          String(m.original_body || ''),
          String(m.edit_history_json || ''),
          Number(m.is_history || 0),
          String(m.ai_analysis_json || ''),
          String(m.status || (m.direction === 'out' ? 'sent' : 'received')),
          Number(m.is_ai || 0),
          Number(m.is_demo || 0),
          m.created_at || formatLocalDateTime()
        );
        stats.messages++;
      }
    } else {
      // MERGE mode: preserve existing data and deduplicate incoming records
      const customerIdMap = new Map();
      const findByPhone = db.prepare('SELECT * FROM customers WHERE phone = ? LIMIT 1');
      const findByJid = db.prepare('SELECT * FROM customers WHERE jid = ? LIMIT 1');
      const findBagTaken = db.prepare('SELECT id FROM customers WHERE bag_number = ? LIMIT 1');
      const insertCustAuto = db.prepare(`
        INSERT INTO customers (phone, jid, name, bag_number, city, notes, ai_enabled, is_demo, created_at, updated_at, contact_type, classification_source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const c of data.customers) {
        const cleanPhone = normalizePhone(c.phone || '') || String(c.phone || '');
        let existing = cleanPhone ? findByPhone.get(cleanPhone) : null;
        if (!existing && c.jid) existing = findByJid.get(c.jid);
        const cType = ['customer', 'supplier', 'other'].includes(c.contact_type) ? c.contact_type : 'customer';

        if (existing) {
          customerIdMap.set(Number(c.id), existing.id);
          if (c.classification_source === 'manual' && existing.classification_source !== 'manual') {
            reclassifyContact(existing.id, cType, 'manual');
          }
          continue;
        }

        let bagNum = c.bag_number !== null && c.bag_number !== undefined && Number(c.bag_number) > 0 ? Number(c.bag_number) : null;
        if (bagNum !== null && findBagTaken.get(bagNum)) {
          bagNum = getNextBagNumber();
        }
        if (cType === 'customer' && !bagNum) bagNum = getNextBagNumber();

        const res = insertCustAuto.run(
          cleanPhone || `merged_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          c.jid || null,
          String(c.name || `جهة #${bagNum || ''}`.trim()),
          bagNum,
          String(c.city || ''),
          String(c.notes || ''),
          c.ai_enabled !== undefined ? Number(c.ai_enabled) : cType === 'customer' ? 1 : 0,
          Number(c.is_demo || 0),
          c.created_at || formatLocalDateTime(),
          c.updated_at || formatLocalDateTime(),
          cType,
          c.classification_source === 'manual' ? 'manual' : 'auto'
        );
        customerIdMap.set(Number(c.id), Number(res.lastInsertRowid));
        stats.customers++;
      }

      const dupCatalogStmt = db.prepare(
        'SELECT id FROM catalog_items WHERE title = ? AND supplier_name = ? AND sku = ? LIMIT 1'
      );
      const insertCatAuto = db.prepare(`
        INSERT INTO catalog_items (title, category, supplier_name, supplier_phone, sku, cost_sar, sell_sar, cost_yer, sell_yer, image_url, keywords, in_stock, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const ci of data.catalog_items) {
        const title = String(ci.title || 'منتج');
        const supName = String(ci.supplier_name || 'تاجر محلي');
        const sku = String(ci.sku || '');
        if (dupCatalogStmt.get(title, supName, sku)) continue;
        insertCatAuto.run(
          title,
          String(ci.category || 'أدوات منزلية'),
          supName,
          String(ci.supplier_phone || ''),
          sku,
          Number(ci.cost_sar || 0),
          Number(ci.sell_sar || 0),
          Number(ci.cost_yer || 0),
          Number(ci.sell_yer || 0),
          remapMediaUrl(ci.image_url),
          String(ci.keywords || ''),
          ci.in_stock !== undefined ? Number(ci.in_stock) : 1,
          Number(ci.is_demo || 0),
          ci.created_at || formatLocalDateTime()
        );
        stats.catalog_items++;
      }

      const batchIdMap = new Map();
      const dupBatchStmt = db.prepare('SELECT id FROM batches WHERE name = ? AND created_at = ? LIMIT 1');
      const insertBatchAuto = db.prepare(`
        INSERT INTO batches (name, source_type, supplier_name, status, coupon_discount_sar, extra_shipping_sar, notes, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const b of data.batches) {
        const bName = String(b.name || 'دفعة مستوردة');
        const bCreated = b.created_at || formatLocalDateTime();
        const existingB = dupBatchStmt.get(bName, bCreated);
        if (existingB) {
          batchIdMap.set(Number(b.id), existingB.id);
          continue;
        }
        const res = insertBatchAuto.run(
          bName,
          String(b.source_type || 'shein'),
          String(b.supplier_name || 'SHEIN'),
          String(b.status || 'collecting'),
          Number(b.coupon_discount_sar || 0),
          Number(b.extra_shipping_sar || 0),
          String(b.notes || ''),
          Number(b.is_demo || 0),
          bCreated
        );
        batchIdMap.set(Number(b.id), Number(res.lastInsertRowid));
        stats.batches++;
      }

      const dupOrderStmt = db.prepare(
        'SELECT id FROM order_items WHERE customer_id = ? AND title = ? AND created_at = ? AND unit_sell_sar = ? LIMIT 1'
      );
      const insertOrderAuto = db.prepare(`
        INSERT INTO order_items (customer_id, batch_id, source_type, supplier_name, title, sku, product_url, image_url, size, color, quantity, original_price_sar, red_price_sar, commission_sar, shipping_sar, unit_cost_sar, unit_sell_sar, unit_sell_yer, total_sell_sar, total_sell_yer, status, sorted_at, notes, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const oi of data.order_items) {
        const targetCust = customerIdMap.get(Number(oi.customer_id));
        if (!targetCust) continue;
        const title = String(oi.title || 'طلب');
        const createdAt = oi.created_at || formatLocalDateTime();
        const unitSellSar = Number(oi.unit_sell_sar || 0);
        if (dupOrderStmt.get(targetCust, title, createdAt, unitSellSar)) continue;
        const targetBatch = oi.batch_id ? batchIdMap.get(Number(oi.batch_id)) ?? null : null;
        insertOrderAuto.run(
          targetCust,
          targetBatch,
          String(oi.source_type || 'shein'),
          String(oi.supplier_name || 'SHEIN'),
          title,
          String(oi.sku || ''),
          String(oi.product_url || ''),
          remapMediaUrl(oi.image_url),
          String(oi.size || ''),
          String(oi.color || ''),
          Math.max(1, Number(oi.quantity || 1)),
          Number(oi.original_price_sar || 0),
          Number(oi.red_price_sar || 0),
          Number(oi.commission_sar || 0),
          Number(oi.shipping_sar || 0),
          Number(oi.unit_cost_sar || 0),
          unitSellSar,
          Number(oi.unit_sell_yer || 0),
          Number(oi.total_sell_sar || 0),
          Number(oi.total_sell_yer || 0),
          String(oi.status || 'confirmed'),
          oi.sorted_at || null,
          String(oi.notes || ''),
          Number(oi.is_demo || 0),
          createdAt
        );
        stats.order_items++;
      }

      const dupPayStmt = db.prepare(
        'SELECT id FROM payments WHERE customer_id = ? AND amount_sar = ? AND amount_yer = ? AND created_at = ? LIMIT 1'
      );
      const insertPayAuto = db.prepare(`
        INSERT INTO payments (customer_id, amount_sar, amount_yer, currency, method, note, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const p of data.payments) {
        const targetCust = customerIdMap.get(Number(p.customer_id));
        if (!targetCust) continue;
        const amtSar = Number(p.amount_sar || 0);
        const amtYer = Number(p.amount_yer || 0);
        const createdAt = p.created_at || formatLocalDateTime();
        if (dupPayStmt.get(targetCust, amtSar, amtYer, createdAt)) continue;
        insertPayAuto.run(
          targetCust,
          amtSar,
          amtYer,
          String(p.currency || 'SAR'),
          String(p.method || 'كريمي'),
          String(p.note || ''),
          Number(p.is_demo || 0),
          createdAt
        );
        stats.payments++;
      }

      const dupMsgByWaId = db.prepare('SELECT id FROM messages WHERE customer_id = ? AND wa_msg_id = ? LIMIT 1');
      const dupMsgExact = db.prepare(
        'SELECT id FROM messages WHERE customer_id = ? AND direction = ? AND body = ? AND created_at = ? AND media_type = ? LIMIT 1'
      );
      const insertMsgAuto = db.prepare(`
        INSERT INTO messages (customer_id, direction, body, media_url, media_type, media_name, media_mime, wa_msg_id, wa_timestamp, is_deleted_remote, deleted_at, is_edited, original_body, edit_history_json, is_history, ai_analysis_json, status, is_ai, is_demo, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const m of data.messages) {
        const targetCust = customerIdMap.get(Number(m.customer_id));
        if (!targetCust) continue;
        const waMsgId = String(m.wa_msg_id || '');
        const dir = m.direction === 'out' ? 'out' : 'in';
        const body = String(m.body || '');
        const createdAt = m.created_at || formatLocalDateTime();
        const mediaType = String(m.media_type || 'text');
        if (waMsgId && dupMsgByWaId.get(targetCust, waMsgId)) continue;
        if (!waMsgId && dupMsgExact.get(targetCust, dir, body, createdAt, mediaType)) continue;
        insertMsgAuto.run(
          targetCust,
          dir,
          body,
          remapMediaUrl(m.media_url),
          mediaType,
          String(m.media_name || ''),
          String(m.media_mime || ''),
          waMsgId,
          Number(m.wa_timestamp || 0),
          Number(m.is_deleted_remote || 0),
          String(m.deleted_at || ''),
          Number(m.is_edited || 0),
          String(m.original_body || ''),
          String(m.edit_history_json || ''),
          Number(m.is_history || 0),
          String(m.ai_analysis_json || ''),
          String(m.status || (dir === 'out' ? 'sent' : 'received')),
          Number(m.is_ai || 0),
          Number(m.is_demo || 0),
          createdAt
        );
        stats.messages++;
      }
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { ok: true, mode, stats };
}
