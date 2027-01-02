import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite, SQLiteConnection, SQLiteDBConnection, capSQLiteSet } from '@capacitor-community/sqlite';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import {
  AuditLogEntry,
  AutoBackupEntry,
  Batch,
  CatalogItem,
  ChatMessage,
  Customer,
  OrderItem,
  Payment,
  SettingsMap,
} from '../types';

export const LEGACY_V2_KEY = 'my_smart_store_v2';
const WEB_SQLITE_FALLBACK_KEY = 'my_smart_store_official_db_v2';
const DB_NAME = 'mysmartstore_official_v2';

export const PHONE_SECRET_KEYS = new Set([
  'gemini_api_key',
  'whatsapp_cloud_token',
  'whatsapp_cloud_verify_token',
  'whatsapp_app_secret',
  'server_pairing_token',
]);

export interface PhoneStoreState {
  nextId: number;
  meta: Record<string, string>;
  settings: SettingsMap;
  customers: Customer[];
  catalog: CatalogItem[];
  batches: Batch[];
  items: OrderItem[];
  payments: Payment[];
  messages: ChatMessage[];
  auditLogs?: AuditLogEntry[];
  autoBackups: Array<{
    id: string;
    kind: 'daily' | 'pre_restore';
    exportedAt: string;
    counts: Record<string, number>;
    totals: Record<string, number>;
    payloadJson: string;
  }>;
}

export function createDefaultSettings(): SettingsMap {
  return {
    store_name: 'متجري الذكي',
    sar_to_yer_rate: '530',
    usd_to_sar_rate: '3.75',
    shein_commission_type: 'percent',
    shein_commission_value: '15',
    shein_shipping_per_item_sar: '8',
    include_shipping_in_profit: '0',
    round_yer_to: '100',
    default_display_currency: 'BOTH',
    bot_mode: 'approve',
    whatsapp_provider: 'baileys',
    whatsapp_cloud_token: '',
    whatsapp_cloud_phone_id: '',
    whatsapp_cloud_verify_token: 'my_smart_store_verify',
    gemini_api_key: '',
    gemini_model: 'gemini-2.5-flash',
    bot_greeting:
      'أهلاً بكِ يا غالية 🌸 أرسلي لي صورة أو رابط المنتج من شي إن (أو أي منتج منزلي أو تجميل) مع المقاس المطلوب، وسأحسب لكِ السعر النهائي بالريال السعودي واليمني فوراً.',
  };
}

export function createEmptyPhoneState(): PhoneStoreState {
  return {
    nextId: 1,
    meta: {},
    settings: createDefaultSettings(),
    customers: [],
    catalog: [],
    batches: [],
    items: [],
    payments: [],
    messages: [],
    auditLogs: [],
    autoBackups: [],
  };
}

export function normalizePhoneStrict(raw: unknown): string {
  if (!raw) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (/@lid$/i.test(str) || /^(import_|restored_|merged_|lid_)/i.test(str)) {
    return '';
  }
  const userPart = str.replace(/@.*$/, '').replace(/:\d+$/, '');
  let digits = userPart.replace(/\D+/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^0(7[01378]\d{7})$/.test(digits)) {
    digits = '967' + digits.slice(1);
  } else if (/^(7[01378]\d{7})$/.test(digits)) {
    digits = '967' + digits;
  } else if (/^0(5\d{8})$/.test(digits)) {
    digits = '966' + digits.slice(1);
  }
  return digits;
}

function hasNativeSqlitePlugin(): boolean {
  if (typeof window === 'undefined') return false;
  const winCap = (window as any).Capacitor;
  return Boolean(winCap?.isNativePlatform?.() && winCap?.Plugins?.CapacitorSQLite);
}

function hasNativeFilesystemPlugin(): boolean {
  if (typeof window === 'undefined') return false;
  const winCap = (window as any).Capacitor;
  return Boolean(winCap?.isNativePlatform?.() && winCap?.Plugins?.Filesystem);
}

function hasNativeSharePlugin(): boolean {
  if (typeof window === 'undefined') return false;
  const winCap = (window as any).Capacitor;
  return Boolean(winCap?.isNativePlatform?.() && winCap?.Plugins?.Share);
}

let sqliteConn: SQLiteConnection | null = null;
let sqliteDb: SQLiteDBConnection | null = null;
let activeState: PhoneStoreState | null = null;
let initPromise: Promise<PhoneStoreState> | null = null;
let txMutex: Promise<any> = Promise.resolve();
let simulateStorageFailure = false;

export function setSimulateStorageFailure(fail: boolean) {
  simulateStorageFailure = fail;
}

async function openNativeSqlite(): Promise<SQLiteDBConnection> {
  if (sqliteDb) return sqliteDb;
  sqliteConn = new SQLiteConnection(CapacitorSQLite);
  const ret = await sqliteConn.checkConnectionsConsistency();
  const isConn = (await sqliteConn.isConnection(DB_NAME, false)).result;
  if (ret.result && isConn) {
    sqliteDb = await sqliteConn.retrieveConnection(DB_NAME, false);
  } else {
    sqliteDb = await sqliteConn.createConnection(DB_NAME, false, 'no-encryption', 2, false);
  }
  await sqliteDb.open();
  await sqliteDb.execute(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY, phone TEXT NOT NULL, jid TEXT NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalog_items (id INTEGER PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS batches (id INTEGER PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, wa_msg_id TEXT NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS auto_backups (id TEXT PRIMARY KEY, kind TEXT NOT NULL, exported_at TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_phone_msgs_wa_id ON messages(wa_msg_id);
    CREATE INDEX IF NOT EXISTS idx_phone_cust_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_phone_cust_jid ON customers(jid);
    CREATE INDEX IF NOT EXISTS idx_phone_audit_entity ON audit_logs(entity_type, entity_id);
  `);
  return sqliteDb;
}

async function loadFromNativeSqlite(db: SQLiteDBConnection): Promise<PhoneStoreState | null> {
  const metaRows = (await db.query('SELECT key, value FROM meta;')).values || [];
  if (metaRows.length === 0) return null;
  const st = createEmptyPhoneState();
  for (const r of metaRows) {
    st.meta[String(r.key)] = String(r.value);
  }
  st.nextId = Math.max(1, Number(st.meta.nextId || 1));

  const setRows = (await db.query('SELECT key, value FROM settings;')).values || [];
  for (const r of setRows) {
    (st.settings as any)[String(r.key)] = String(r.value);
  }

  const parseRows = <T>(rows: any[]): T[] =>
    rows
      .map((r) => {
        try {
          return JSON.parse(String(r.json)) as T;
        } catch {
          return null;
        }
      })
      .filter(Boolean) as T[];

  st.customers = parseRows<Customer>((await db.query('SELECT json FROM customers ORDER BY id ASC;')).values || []);
  st.catalog = parseRows<CatalogItem>((await db.query('SELECT json FROM catalog_items ORDER BY id DESC;')).values || []);
  st.batches = parseRows<Batch>((await db.query('SELECT json FROM batches ORDER BY id DESC;')).values || []);
  st.items = parseRows<OrderItem>((await db.query('SELECT json FROM order_items ORDER BY id ASC;')).values || []);
  st.payments = parseRows<Payment>((await db.query('SELECT json FROM payments ORDER BY id ASC;')).values || []);
  st.messages = parseRows<ChatMessage>((await db.query('SELECT json FROM messages ORDER BY id ASC;')).values || []);
  st.auditLogs = parseRows<AuditLogEntry>((await db.query('SELECT json FROM audit_logs ORDER BY id DESC LIMIT 400;')).values || []);
  const abRows = (await db.query('SELECT json FROM auto_backups ORDER BY exported_at DESC;')).values || [];
  st.autoBackups = parseRows(abRows);
  return st;
}

async function persistFullStateToNativeSqlite(db: SQLiteDBConnection, st: PhoneStoreState): Promise<void> {
  const set: capSQLiteSet[] = [
    { statement: 'DELETE FROM meta;', values: [] },
    { statement: 'DELETE FROM settings;', values: [] },
    { statement: 'DELETE FROM customers;', values: [] },
    { statement: 'DELETE FROM catalog_items;', values: [] },
    { statement: 'DELETE FROM batches;', values: [] },
    { statement: 'DELETE FROM order_items;', values: [] },
    { statement: 'DELETE FROM payments;', values: [] },
    { statement: 'DELETE FROM messages;', values: [] },
    { statement: 'DELETE FROM audit_logs;', values: [] },
    { statement: 'DELETE FROM auto_backups;', values: [] },
    { statement: 'INSERT INTO meta (key, value) VALUES (?, ?);', values: ['nextId', String(st.nextId)] },
  ];

  for (const [k, v] of Object.entries(st.meta)) {
    if (k === 'nextId') continue;
    set.push({ statement: 'INSERT INTO meta (key, value) VALUES (?, ?);', values: [k, String(v)] });
  }
  for (const [k, v] of Object.entries(st.settings)) {
    set.push({ statement: 'INSERT INTO settings (key, value) VALUES (?, ?);', values: [k, String(v ?? '')] });
  }
  for (const c of st.customers) {
    set.push({
      statement: 'INSERT INTO customers (id, phone, jid, json) VALUES (?, ?, ?, ?);',
      values: [c.id, c.phone || '', c.jid || '', JSON.stringify(c)],
    });
  }
  for (const ci of st.catalog) {
    set.push({
      statement: 'INSERT INTO catalog_items (id, json) VALUES (?, ?);',
      values: [ci.id, JSON.stringify(ci)],
    });
  }
  for (const b of st.batches) {
    set.push({
      statement: 'INSERT INTO batches (id, json) VALUES (?, ?);',
      values: [b.id, JSON.stringify(b)],
    });
  }
  for (const it of st.items) {
    set.push({
      statement: 'INSERT INTO order_items (id, customer_id, json) VALUES (?, ?, ?);',
      values: [it.id, it.customer_id, JSON.stringify(it)],
    });
  }
  for (const p of st.payments) {
    set.push({
      statement: 'INSERT INTO payments (id, customer_id, json) VALUES (?, ?, ?);',
      values: [p.id, p.customer_id, JSON.stringify(p)],
    });
  }
  for (const m of st.messages) {
    set.push({
      statement: 'INSERT INTO messages (id, customer_id, wa_msg_id, json) VALUES (?, ?, ?, ?);',
      values: [m.id, m.customer_id, m.wa_msg_id || '', JSON.stringify(m)],
    });
  }
  for (const al of (st.auditLogs || []).slice(0, 400)) {
    set.push({
      statement: 'INSERT INTO audit_logs (id, entity_type, entity_id, json) VALUES (?, ?, ?, ?);',
      values: [al.id, al.entity_type, al.entity_id, JSON.stringify(al)],
    });
  }
  for (const ab of st.autoBackups) {
    set.push({
      statement: 'INSERT INTO auto_backups (id, kind, exported_at, json) VALUES (?, ?, ?, ?);',
      values: [ab.id, ab.kind, ab.exportedAt, JSON.stringify(ab)],
    });
  }

  await db.executeSet(set, true);
}

// Browser IndexedDB / Storage fallback when CapacitorSQLite native plugin is unavailable
function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

async function idbGetState(): Promise<PhoneStoreState | null> {
  if (!hasIndexedDb()) return null;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('kv', 'readonly');
        const getReq = tx.objectStore('kv').get('state');
        getReq.onsuccess = () => {
          db.close();
          resolve((getReq.result as PhoneStoreState) || null);
        };
        getReq.onerror = () => {
          db.close();
          resolve(null);
        };
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSetState(st: PhoneStoreState): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(st, 'state');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        const err = tx.error || new Error('فشل حفظ البيانات في قاعدة بيانات المتصفح');
        db.close();
        reject(err);
      };
    };
    req.onerror = () => reject(req.error || new Error('تعذر فتح قاعدة بيانات التخزين المحلي'));
  });
}

async function persistPhoneState(st: PhoneStoreState): Promise<void> {
  if (simulateStorageFailure) {
    throw new Error('فشل حفظ البيانات: مساحة التخزين ممتلئة — يرجى تفريغ مساحة وتصدير نسخة احتياطية فوراً');
  }
  try {
    if (hasNativeSqlitePlugin()) {
      const db = await openNativeSqlite();
      await persistFullStateToNativeSqlite(db, st);
      return;
    }
    if (hasIndexedDb()) {
      await idbSetState(st);
      return;
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WEB_SQLITE_FALLBACK_KEY, JSON.stringify(st));
      return;
    }
  } catch (err: any) {
    const detail = err?.message ? ` (${err.message})` : '';
    throw new Error(`تعذر حفظ العملية في التخزين المحلي — لم يتم فقدان بياناتك السابقة، يرجى التحقق من المساحة المتوفرة${detail}`);
  }
}

function cloneState(st: PhoneStoreState): PhoneStoreState {
  return JSON.parse(JSON.stringify(st));
}

function computeVerificationSums(items: OrderItem[], payments: Payment[]) {
  const active = (items || []).filter((i) => i.status !== 'quoted' && i.status !== 'cancelled');
  const revSar = Number(active.reduce((s, i) => s + Number(i.total_sell_sar || 0), 0).toFixed(2));
  const paidSar = Number((payments || []).reduce((s, p) => s + Number(p.amount_sar || 0), 0).toFixed(2));
  return { revSar, paidSar };
}

async function loadInitialStateWithVerifiedMigration(): Promise<PhoneStoreState> {
  let loaded: PhoneStoreState | null = null;

  if (hasNativeSqlitePlugin()) {
    const db = await openNativeSqlite();
    loaded = await loadFromNativeSqlite(db);
  } else if (hasIndexedDb()) {
    loaded = await idbGetState();
  } else if (typeof localStorage !== 'undefined') {
    const rawNew = localStorage.getItem(WEB_SQLITE_FALLBACK_KEY);
    if (rawNew) {
      try {
        loaded = JSON.parse(rawNew) as PhoneStoreState;
      } catch {
        loaded = null;
      }
    }
  }

  if (loaded && loaded.meta?.initialized === '1') {
    loaded.settings = { ...createDefaultSettings(), ...(loaded.settings || {}) };
    loaded.autoBackups = Array.isArray(loaded.autoBackups) ? loaded.autoBackups : [];
    return loaded;
  }

  // P1-D2: Check for legacy localStorage['my_smart_store_v2'], migrate with verification, and NEVER delete original!
  if (typeof localStorage !== 'undefined') {
    const rawLegacy = localStorage.getItem(LEGACY_V2_KEY);
    if (rawLegacy) {
      try {
        const legacy = JSON.parse(rawLegacy);
        if (legacy && typeof legacy === 'object') {
          const migrated = createEmptyPhoneState();
          migrated.settings = { ...createDefaultSettings(), ...(legacy.settings || {}) };
          migrated.customers = Array.isArray(legacy.customers)
            ? legacy.customers.map((c: any) => ({
                ...c,
                phone: normalizePhoneStrict(c.phone),
                jid: c.jid || (normalizePhoneStrict(c.phone) ? `${normalizePhoneStrict(c.phone)}@s.whatsapp.net` : ''),
              }))
            : [];
          migrated.catalog = Array.isArray(legacy.catalog) ? legacy.catalog : [];
          migrated.batches = Array.isArray(legacy.batches) ? legacy.batches : [];
          migrated.items = Array.isArray(legacy.items) ? legacy.items : [];
          migrated.payments = Array.isArray(legacy.payments) ? legacy.payments : [];
          migrated.messages = Array.isArray(legacy.messages) ? legacy.messages : [];

          const allIds = [
            Number(legacy.nextId || 1),
            ...migrated.customers.map((x) => Number(x.id || 0)),
            ...migrated.catalog.map((x) => Number(x.id || 0)),
            ...migrated.batches.map((x) => Number(x.id || 0)),
            ...migrated.items.map((x) => Number(x.id || 0)),
            ...migrated.payments.map((x) => Number(x.id || 0)),
            ...migrated.messages.map((x) => Number(x.id || 0)),
          ];
          migrated.nextId = Math.max(1, ...allIds) + 1;

          // Verify counts and amounts match legacy source 100%
          const beforeSums = computeVerificationSums(legacy.items || [], legacy.payments || []);
          const afterSums = computeVerificationSums(migrated.items, migrated.payments);
          if (
            migrated.customers.length !== (legacy.customers || []).length ||
            migrated.items.length !== (legacy.items || []).length ||
            migrated.payments.length !== (legacy.payments || []).length ||
            beforeSums.revSar !== afterSums.revSar ||
            beforeSums.paidSar !== afterSums.paidSar
          ) {
            throw new Error('عدم تطابق أثناء التحقق من ترحيل البيانات القديمة — تم الاحتفاظ بالأصل دون مساس');
          }

          migrated.meta = {
            initialized: '1',
            migrated_from_v2: '1',
            migrated_at: new Date().toISOString(),
          };
          await persistPhoneState(migrated);
          return migrated;
        }
      } catch (err) {
        console.error('[PhoneStore] Legacy migration error (original preserved):', err);
      }
    }
  }

  const fresh = createEmptyPhoneState();
  fresh.meta = { initialized: '1', created_at: new Date().toISOString() };
  try {
    await persistPhoneState(fresh);
  } catch {
    // Allow read startup even if storage is temporarily locked; subsequent writes will surface explicit errors
  }
  return fresh;
}

export async function ensurePhoneStoreReady(): Promise<PhoneStoreState> {
  if (activeState) return activeState;
  if (!initPromise) {
    initPromise = loadInitialStateWithVerifiedMigration().then((st) => {
      activeState = st;
      return st;
    });
  }
  return initPromise;
}

export async function readPhoneStore<T>(reader: (state: PhoneStoreState) => T): Promise<T> {
  await txMutex.catch(() => {});
  const st = await ensurePhoneStoreReady();
  return reader(st);
}

/**
 * P1-D3 & P1-D4: Serialized atomic mutation.
 * - Never awaits network calls inside `mutator` (mutator is strictly synchronous!).
 * - Clones state before mutating; if `persistPhoneState` throws (e.g. disk full / QuotaExceededError),
 *   in-memory `activeState` is untouched (clean rollback) and the error is thrown to the caller!
 */
export function mutatePhoneStore<T>(mutator: (draft: PhoneStoreState) => T): Promise<T> {
  const nextOp = txMutex
    .catch(() => {})
    .then(async () => {
      const current = await ensurePhoneStoreReady();
      const draft = cloneState(current);
      const result = mutator(draft);
      await persistPhoneState(draft);
      activeState = draft;
      return result;
    });
  txMutex = nextOp;
  return nextOp;
}

// P1-D1: Save images as real files on Android device filesystem instead of base64 blobs in DB!
export async function saveMediaFileOnDevice(
  dataUrlOrBase64: string,
  filenameHint = 'photo.jpg',
  mimeHint = 'image/jpeg'
): Promise<string> {
  const cleanStr = String(dataUrlOrBase64 || '').trim();
  if (!cleanStr) return '';
  if (!hasNativeFilesystemPlugin()) {
    if (cleanStr.startsWith('data:')) return cleanStr;
    return `data:${mimeHint || 'image/jpeg'};base64,${cleanStr}`;
  }

  let b64 = cleanStr;
  const idx = b64.indexOf(';base64,');
  if (idx >= 0) b64 = b64.slice(idx + 8);

  const extMatch = filenameHint.match(/\.[a-zA-Z0-9]{2,5}$/);
  const ext = extMatch ? extMatch[0].toLowerCase() : mimeHint.includes('png') ? '.png' : '.jpg';
  const safeFile = `media/img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;

  await Filesystem.writeFile({
    path: safeFile,
    data: b64,
    directory: Directory.Data,
    recursive: true,
  });
  const uriRes = await Filesystem.getUri({
    path: safeFile,
    directory: Directory.Data,
  });
  return Capacitor.convertFileSrc(uriRes.uri);
}

export async function readDeviceMediaFileAsBase64(url: string): Promise<{
  filename: string;
  mime: string;
  size: number;
  base64: string;
} | null> {
  if (!url) return null;
  if (url.startsWith('data:')) {
    const m = url.match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    const b64 = m[2];
    const ext = m[1].includes('png') ? '.png' : '.jpg';
    return {
      filename: `inline_${Math.random().toString(36).slice(2, 8)}${ext}`,
      mime: m[1],
      size: Math.floor((b64.length * 3) / 4),
      base64: b64,
    };
  }
  if (!hasNativeFilesystemPlugin()) return null;
  const mediaIdx = url.indexOf('/media/');
  if (mediaIdx < 0) return null;
  const relPath = decodeURIComponent(url.slice(mediaIdx + 1).split('?')[0]);
  const filename = relPath.split('/').pop() || 'image.jpg';
  try {
    const readRes = await Filesystem.readFile({
      path: relPath,
      directory: Directory.Data,
    });
    const b64 = typeof readRes.data === 'string' ? readRes.data : '';
    if (!b64) return null;
    const mime = filename.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return {
      filename,
      mime,
      size: Math.floor((b64.length * 3) / 4),
      base64: b64,
    };
  } catch {
    return null;
  }
}

export async function shareOrDownloadFile(opts: {
  fileName: string;
  content: string;
  mimeType: string;
  title: string;
}): Promise<{ method: 'native_share' | 'native_saved' | 'browser_download'; path?: string }> {
  if (hasNativeFilesystemPlugin()) {
    const b64 =
      typeof Buffer !== 'undefined'
        ? Buffer.from(opts.content, 'utf8').toString('base64')
        : btoa(unescape(encodeURIComponent(opts.content)));
    const writeRes = await Filesystem.writeFile({
      path: `exports/${opts.fileName}`,
      data: b64,
      directory: Directory.Cache,
      recursive: true,
    });
    if (hasNativeSharePlugin()) {
      await Share.share({
        title: opts.title,
        text: opts.title,
        url: writeRes.uri,
        dialogTitle: opts.title,
      });
      return { method: 'native_share', path: writeRes.uri };
    }
    return { method: 'native_saved', path: writeRes.uri };
  }

  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof Blob !== 'undefined') {
    const blob = new Blob([opts.content], { type: opts.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = opts.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return { method: 'browser_download' };
}

export function listAutoBackupsFromState(st: PhoneStoreState): AutoBackupEntry[] {
  return (st.autoBackups || []).map((ab) => ({
    id: ab.id,
    kind: ab.kind,
    exportedAt: ab.exportedAt,
    counts: ab.counts,
    totals: ab.totals as any,
  }));
}
