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
}
