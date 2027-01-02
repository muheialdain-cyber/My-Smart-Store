import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import {
  db,
  WA_AUTH_DIR,
  UPLOADS_DIR,
  getSettings,
  findOrCreateCustomer,
  normalizePhone,
  archiveMessage,
  markMessageRevoked,
  markMessageEdited,
  updateMessageDeliveryStatus,
  formatLocalDateTime,
  getKnownSupplierPhones,
  reclassifyContact,
} from './db.mjs';
import { processCustomerMessage } from './ai.mjs';
import { classifyContactFromContent } from './classifier.mjs';

const logger = pino({ level: 'silent' });

function unwrapBaileysMessage(raw) {
  let curr = raw;
  for (let i = 0; i < 6 && curr; i++) {
    if (curr.ephemeralMessage?.message) curr = curr.ephemeralMessage.message;
    else if (curr.viewOnceMessage?.message) curr = curr.viewOnceMessage.message;
    else if (curr.viewOnceMessageV2?.message) curr = curr.viewOnceMessageV2.message;
    else if (curr.viewOnceMessageV2Extension?.message) curr = curr.viewOnceMessageV2Extension.message;
    else if (curr.documentWithCaptionMessage?.message) curr = curr.documentWithCaptionMessage.message;
    else if (curr.editedMessage?.message) curr = curr.editedMessage.message;
    else break;
  }
  return curr;
}

function guessExtension(mime = '', fileName = '', fallback = '.bin') {
  const fromName = fileName ? path.extname(fileName) : '';
  if (fromName && /^[.a-zA-Z0-9]{2,8}$/.test(fromName)) return fromName.toLowerCase();
  const m = String(mime || '').toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('mp4')) return '.mp4';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  if (m.includes('ogg') || m.includes('opus')) return '.ogg';
  if (m.includes('aac') || m.includes('m4a')) return '.m4a';
  if (m.includes('pdf')) return '.pdf';
  if (m.includes('sheet') || m.includes('excel')) return '.xlsx';
  if (m.includes('word')) return '.docx';
  if (m.includes('text/plain')) return '.txt';
  return fallback;
}

function extractTextOnly(rawContent) {
  const m = unwrapBaileysMessage(rawContent);
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    m.templateButtonReplyMessage?.selectedDisplayText ||
    ''
  );
}

function toTimestampMs(rawTs) {
  if (!rawTs) return Date.now();
  const n = typeof rawTs === 'object' && typeof rawTs.toNumber === 'function' ? rawTs.toNumber() : Number(rawTs);
  if (!Number.isFinite(n) || n <= 0) return Date.now();
  return n < 1e12 ? n * 1000 : n;
}

class WhatsAppManager {
  constructor() {
    this.sock = null;
    // disconnected | connecting | reconnecting | qr_ready | pairing_code_ready | connected | needs_relink | banned_temp | outdated
    this.status = 'disconnected';
    this.isConnecting = false;
    this.reconnectTimer = null;
    this.pairingTimer = null;
    this.qrDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = '';
    this.phoneInfo = null;
    this.lastError = '';
    this.shouldReconnect = false;
    this.reconnectAttempts = 0;
    this.recentBotMsgIds = new Set();
    this.lidToPnMap = new Map();
    this.contactNamesMap = new Map();
    this._socketFactory = null;

    // P1-E4: Polite auto-reply rate limiter (min spacing + per-minute ceiling)
    this.autoReplyTimestamps = [];
    this.lastAutoReplyAt = 0;
  }

  setSocketFactoryForTest(fn) {
    this._socketFactory = typeof fn === 'function' ? fn : null;
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  clearPairingTimer() {
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer);
      this.pairingTimer = null;
    }
  }

  scheduleReconnect(delayMs) {
    this.clearReconnectTimer();
    const wait = Math.max(150, Number(delayMs || 1000));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shouldReconnect || this.status === 'connected') return;
      this.connect({ isAutoReconnect: true }).catch((err) => {
        console.warn('[WhatsApp] Auto-reconnect attempt failed:', err?.message || err);
        if (this.shouldReconnect) {
          const nextDelay = Math.min(30000, 1000 * 2 ** Math.min(this.reconnectAttempts++, 5));
          this.status = 'reconnecting';
          this.scheduleReconnect(nextDelay);
        }
      });
    }, wait);
  }

  hasSavedSession() {
    try {
      const credsPath = path.join(WA_AUTH_DIR, 'creds.json');
      if (!fs.existsSync(credsPath)) return false;
      const raw = fs.readFileSync(credsPath, 'utf8');
      if (!raw.trim()) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed?.registered || parsed?.me?.id);
    } catch {
      return false;
    }
  }

  async autoResumeIfSessionExists() {
    if (process.env.WASITA_NO_AUTO_WA === '1') return false;
    if (!this.hasSavedSession()) return false;
    if (this.status === 'connected' || this.isConnecting) return true;
    try {
      await this.connect({ isAutoReconnect: true });
      return true;
    } catch (err) {
      console.warn('[WhatsApp] Initial session resume deferred, will retry:', err?.message || err);
      this.shouldReconnect = true;
      this.status = 'reconnecting';
      this.scheduleReconnect(3000);
      return false;
    }
  }

  getLanUrls() {
    const port = Number(process.env.PORT || 3456);
    const urls = [];
    try {
      const nets = os.networkInterfaces();
      for (const ifaces of Object.values(nets)) {
        for (const iface of ifaces || []) {
          if (iface.family === 'IPv4' && !iface.internal) {
            urls.push(`http://${iface.address}:${port}`);
          }
        }
      }
    } catch {
      // ignore
    }
    return urls;
  }

  getStatus() {
    const settings = getSettings();
    return {
      provider: settings.whatsapp_provider || 'baileys',
      status: this.status,
      hasSession: this.hasSavedSession(),
      qrDataUrl: this.qrDataUrl,
      pairingCode: this.pairingCode,
      phoneInfo: this.phoneInfo,
      lastError: this.lastError,
      botMode: settings.bot_mode || 'approve',
      lanUrls: this.getLanUrls(),
    };
  }

  cacheContacts(contacts = []) {
    for (const c of contacts || []) {
      const id = c?.id || '';
      const lid = c?.lid || (id.endsWith('@lid') ? id : '');
      const pn = c?.phoneNumber || (!id.endsWith('@lid') ? id : '');
      const name = c?.name || c?.notify || c?.verifiedName || '';
      if (lid && pn && !pn.endsWith('@lid')) {
        this.lidToPnMap.set(lid, pn);
      }
      if (name) {
        if (id) this.contactNamesMap.set(id, name);
        if (lid) this.contactNamesMap.set(lid, name);
        if (pn) this.contactNamesMap.set(pn, name);
      }
    }
  }

  resolveContactIdentity(remoteJid, key = {}, fallbackName = '') {
    const rawJid = String(remoteJid || '').trim();
    let effectiveJid = rawJid;
    let phone = '';

    if (rawJid.endsWith('@lid')) {
      const mapped =
        key?.senderPn ||
        key?.participantPn ||
        (key?.senderAlt && !String(key.senderAlt).endsWith('@lid') ? key.senderAlt : '') ||
        this.lidToPnMap.get(rawJid) ||
        '';
      const cleanMapped = normalizePhone(mapped);
      if (cleanMapped) {
        phone = cleanMapped;
        effectiveJid = `${cleanMapped}@s.whatsapp.net`;
        this.lidToPnMap.set(rawJid, effectiveJid);
      } else {
        // P1-C5: Never display or save @lid digits as a phone number!
        phone = '';
        effectiveJid = rawJid;
      }
    } else {
      phone = normalizePhone(rawJid);
      if (phone && !effectiveJid.includes('@')) {
        effectiveJid = `${phone}@s.whatsapp.net`;
      }
    }

    const name =
      (fallbackName && fallbackName.trim()) ||
      this.contactNamesMap.get(effectiveJid) ||
      this.contactNamesMap.get(rawJid) ||
      '';
    return { phone, jid: effectiveJid, name };
  }

  async reconnect() {
    this.clearReconnectTimer();
    this.clearPairingTimer();
    if (this.status === 'connected' && this.sock) {
      return this.getStatus();
    }
    if (this.sock) {
      const old = this.sock;
      this.sock = null;
      try {
        old.end(undefined);
      } catch {
        // ignore
      }
    }
    this.isConnecting = false;
    this.reconnectAttempts = 0;
    this.shouldReconnect = true;
    return this.connect({ isAutoReconnect: true });
  }

  async connect({ pairingPhone = '', replaceSession = false, isAutoReconnect = false } = {}) {
    const cleanPairingPhone = normalizePhone(pairingPhone);
    const savedSessionExists = this.hasSavedSession();

    // P1-C4: Never wipe a saved session unless replaceSession is explicitly confirmed by the user!
    if (savedSessionExists && !replaceSession && cleanPairingPhone) {
      const err = new Error('توجد جلسة واتساب محفوظة بالفعل. استخدم «إعادة الاتصال» لاستعادة الجلسة، أو اختر «تغيير الرقم» بعد التأكيد.');
      err.statusCode = 409;
      throw err;
    }

    if (replaceSession) {
      await this.disconnect(true);
    } else if (this.status === 'connected' && this.sock) {
      return this.getStatus();
    } else if (this.isConnecting) {
      return this.getStatus();
    }

    this.clearReconnectTimer();
    this.clearPairingTimer();

    if (this.sock) {
      const stale = this.sock;
      this.sock = null;
      try {
        stale.end(undefined);
      } catch {
        // ignore
      }
    }

    this.isConnecting = true;
    this.shouldReconnect = true;
    this.status = isAutoReconnect && savedSessionExists ? 'reconnecting' : 'connecting';
    this.lastError = '';
    this.qrDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = cleanPairingPhone;

    try {
      let sock;
      if (this._socketFactory) {
        sock = await this._socketFactory({ pairingPhone: cleanPairingPhone });
      } else {
        const { state, saveCreds } = await useMultiFileAuthState(WA_AUTH_DIR);
        let version;
        try {
          const latest = await fetchLatestBaileysVersion();
          version = latest.version;
        } catch {
          version = [2, 3000, 1015901307];
        }

        sock = makeWASocket({
          version,
          auth: state,
          logger,
          printQRInTerminal: false,
          browser: cleanPairingPhone ? ['Ubuntu', 'Chrome', '20.0.0'] : ['My Smart Store', 'Chrome', '131.0.0'],
          syncFullHistory: true,
        });

        sock.ev.on('creds.update', () => {
          if (this.sock !== sock) return;
          saveCreds();
        });
      }

      this.sock = sock;
      this.isConnecting = false;
      let pairingRequested = false;

      sock.ev.on('contacts.upsert', (contacts) => {
        if (this.sock !== sock) return;
        this.cacheContacts(contacts);
      });
      sock.ev.on('contacts.update', (contacts) => {
        if (this.sock !== sock) return;
        this.cacheContacts(contacts);
      });
      sock.ev.on('chats.phoneNumberShare', ({ lid, jid }) => {
        if (this.sock !== sock) return;
        if (lid && jid) this.lidToPnMap.set(lid, jid);
      });

      sock.ev.on('connection.update', async (update) => {
        // P1-C2: Strictly ignore events from any older/stale socket
        if (this.sock !== sock) return;

        const { connection, lastDisconnect, qr } = update || {};

        if (cleanPairingPhone && !sock.authState?.creds?.registered && !pairingRequested && (qr || connection === 'connecting')) {
          pairingRequested = true;
          this.clearPairingTimer();
          this.pairingTimer = setTimeout(async () => {
            try {
              if (!this.sock || this.sock !== sock) return;
              const rawCode = await sock.requestPairingCode(cleanPairingPhone);
              if (this.sock !== sock) return;
              const formatted = rawCode ? (rawCode.match(/.{1,4}/g)?.join('-') || rawCode) : '';
              this.pairingCode = formatted;
              this.qrDataUrl = '';
              this.status = 'pairing_code_ready';
            } catch (e) {
              if (this.sock !== sock) return;
              this.lastError = `تعذر إصدار كود الربط: ${e.message}`;
              this.status = 'disconnected';
            }
          }, 2500);
          return;
        }

        if (qr && !cleanPairingPhone) {
          this.status = 'qr_ready';
          this.pairingCode = '';
          try {
            this.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          } catch (e) {
            this.lastError = e.message;
          }
        }

        if (connection === 'open') {
          this.clearReconnectTimer();
          this.status = 'connected';
          this.isConnecting = false;
          this.reconnectAttempts = 0;
          this.qrDataUrl = '';
          this.pairingCode = '';
          this.lastError = '';
          this.phoneInfo = {
            id: sock.user?.id || '',
            name: sock.user?.name || 'واتساب الأعمال',
          };
          console.log('[WhatsApp] Connected as:', this.phoneInfo.id);
        } else if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          const isLoggedOut = code === DisconnectReason.loggedOut || code === 401;
          const isForbiddenOrBan = code === 403;
          const isReplaced = code === DisconnectReason.connectionReplaced || code === 440;
          const isOutdated = code === 405;

          this.sock = null;
          this.isConnecting = false;
          this.qrDataUrl = '';
          this.clearPairingTimer();

          if (isLoggedOut) {
            this.clearReconnectTimer();
            this.status = 'needs_relink';
            this.shouldReconnect = false;
            this.reconnectAttempts = 0;
            this.phoneInfo = null;
            this.pairingCode = '';
            try {
              fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
              fs.mkdirSync(WA_AUTH_DIR, { recursive: true });
            } catch {
              // ignore
            }
            this.lastError = 'تم إلغاء ربط الجهاز من واتساب. يرجى إعادة الربط مجدداً.';
          } else if (isForbiddenOrBan) {
            this.clearReconnectTimer();
            this.status = 'banned_temp';
            this.shouldReconnect = false;
            this.lastError = 'تم إيقاف الجلسة مؤقتاً من واتساب. انتظر قليلاً ثم جرّب إعادة الاتصال.';
          } else if (isOutdated) {
            this.clearReconnectTimer();
            this.status = 'outdated';
            this.shouldReconnect = false;
            this.lastError = 'بروتوكول الاتصال قديم ويحتاج تحديث التطبيق.';
          } else if (isReplaced) {
            this.clearReconnectTimer();
            this.status = 'disconnected';
            this.shouldReconnect = false;
            this.lastError = 'تم فتح نفس الجلسة من جهاز آخر. اضغط «إعادة الاتصال» للمتابعة هنا.';
          } else if (this.shouldReconnect) {
            // P1-C1: Set status='reconnecting' and schedule via single cancellable timer (handles 515 immediately!)
            this.status = 'reconnecting';
            const delayMs =
              code === 515 || code === DisconnectReason.restartRequired
                ? 450
                : Math.min(30000, 1000 * 2 ** Math.min(this.reconnectAttempts++, 5));
            this.scheduleReconnect(delayMs);
          } else {
            this.status = 'disconnected';
          }
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (this.sock !== sock) return;
        const isLive = type === 'notify';
        for (const msg of messages || []) {
          try {
            await this.handleIncomingBaileysMessage(msg, { isLive });
          } catch (err) {
            console.error('[WhatsApp] Error handling message:', err.message);
          }
        }
      });

      sock.ev.on('messages.update', (updates) => {
        if (this.sock !== sock) return;
        for (const u of updates || []) {
          try {
            const msgId = u?.key?.id;
            if (!msgId) continue;
            if (u.update?.messageStubType === 1 || u.update?.message === null) {
              markMessageRevoked(msgId);
            } else if (u.update?.message) {
              const edited = extractTextOnly(u.update.message);
              if (edited) markMessageEdited(msgId, edited);
            }
            // P1-E2: Track real WhatsApp delivery & read receipts
            const receiptCode = u.update?.status;
            if (typeof receiptCode === 'number') {
              if (receiptCode === 3) {
                updateMessageDeliveryStatus(msgId, 'delivered');
              } else if (receiptCode >= 4) {
                updateMessageDeliveryStatus(msgId, 'read');
              } else if (receiptCode === 0) {
                updateMessageDeliveryStatus(msgId, 'failed', 'تعذر تسليم الرسالة من خادم واتساب');
              }
            }
          } catch {
            // ignore
          }
        }
      });

      sock.ev.on('message-receipt.update', (receipts) => {
        if (this.sock !== sock) return;
        for (const r of receipts || []) {
          try {
            const msgId = r?.key?.id;
            if (!msgId) continue;
            if (r?.receipt?.readTimestamp || r?.receipt?.playedTimestamp) {
              updateMessageDeliveryStatus(msgId, 'read');
            } else if (r?.receipt?.receiptTimestamp) {
              updateMessageDeliveryStatus(msgId, 'delivered');
            }
          } catch {
            // ignore
          }
        }
      });

      sock.ev.on('messages.delete', (del) => {
        if (this.sock !== sock) return;
        if (del && 'keys' in del && Array.isArray(del.keys)) {
          for (const k of del.keys) {
            if (k?.id) markMessageRevoked(k.id);
          }
        }
      });

      sock.ev.on('messaging-history.set', async ({ contacts, chats, messages }) => {
        if (this.sock !== sock) return;
        try {
          this.cacheContacts(contacts);
          for (const ch of chats || []) {
            if (ch?.id && ch?.name) this.contactNamesMap.set(ch.id, ch.name);
            if (ch?.lidJid && ch?.pnJid) this.lidToPnMap.set(ch.lidJid, ch.pnJid);
          }
          const sorted = [...(messages || [])].sort(
            (a, b) => toTimestampMs(a.messageTimestamp) - toTimestampMs(b.messageTimestamp)
          );
          let mediaDownloaded = 0;
          const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
          for (const msg of sorted) {
            if (this.sock !== sock) return;
            const tsMs = toTimestampMs(msg.messageTimestamp);
            const allowMedia = mediaDownloaded < 20 && tsMs >= sevenDaysAgo;
            try {
              const res = await this.handleIncomingBaileysMessage(msg, {
                isLive: false,
                isHistory: true,
                downloadMedia: allowMedia,
              });
              if (res?.downloadedMedia) mediaDownloaded++;
            } catch {
              // skip malformed history item
            }
          }
          console.log(`[WhatsApp] History sync archived ${sorted.length} messages.`);
        } catch (err) {
          console.error('[WhatsApp] History sync error:', err.message);
        }
      });

      if (!this._socketFactory && !isAutoReconnect) {
        if (cleanPairingPhone) {
          const deadline = Date.now() + 14000;
          while (Date.now() < deadline && !this.pairingCode && !this.lastError && this.status !== 'connected') {
            await new Promise((r) => setTimeout(r, 350));
          }
        } else if (!savedSessionExists) {
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline && !this.qrDataUrl && !this.lastError && this.status !== 'connected') {
            await new Promise((r) => setTimeout(r, 300));
          }
        }
      }

      return this.getStatus();
    } catch (err) {
      this.isConnecting = false;
      this.status = 'disconnected';
      this.lastError = err.message;
      throw err;
    }
  }

  async disconnect(clearAuth = false) {
    this.shouldReconnect = false;
    this.isConnecting = false;
    this.clearReconnectTimer();
    this.clearPairingTimer();
    const current = this.sock;
    this.sock = null;
    try {
      if (current) {
        if (clearAuth) await current.logout().catch(() => {});
        current.end(undefined);
      }
    } catch {
      // ignore
    }
    this.status = 'disconnected';
    this.qrDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = '';
    this.phoneInfo = null;
    this.lastError = '';
    if (clearAuth) {
      try {
        fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
        fs.mkdirSync(WA_AUTH_DIR, { recursive: true });
      } catch {
        // ignore
      }
    }
    return this.getStatus();
  }

  async downloadMediaSafe(msg, mediaType, mime = '', originalName = '') {
    if (!this.sock) return '';
    try {
      const buffer = await downloadMediaMessage(
        msg,
        'buffer',
        {},
        { logger, reuploadRequest: this.sock.updateMediaMessage }
      );
      if (!buffer || buffer.length === 0) return '';
      const fallback =
        mediaType === 'image'
          ? '.jpg'
          : mediaType === 'video'
          ? '.mp4'
          : mediaType === 'audio'
          ? '.ogg'
          : mediaType === 'sticker'
          ? '.webp'
          : '.bin';
      const ext = guessExtension(mime, originalName, fallback);
      const fileName = `wa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, fileName), buffer);
      return `/uploads/${fileName}`;
    } catch (err) {
      console.error(`[WhatsApp] Failed to download ${mediaType}:`, err.message);
      return '';
    }
  }

  async handleIncomingBaileysMessage(msg, { isLive = true, isHistory = false, downloadMedia = true } = {}) {
    if (!msg?.message) return null;
    const remoteJid = msg.key?.remoteJid || '';
    if (
      !remoteJid ||
      remoteJid.endsWith('@g.us') ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@newsletter')
    ) {
      return null;
    }

    const protoMsg = msg.message.protocolMessage || msg.message.editedMessage?.message?.protocolMessage;
    if (protoMsg) {
      const targetId = protoMsg.key?.id;
      if (protoMsg.type === 0 && targetId) {
        markMessageRevoked(targetId);
        return { protocol: 'revoke', targetId };
      }
      if (protoMsg.type === 14 && targetId) {
        const editedText = extractTextOnly(protoMsg.editedMessage);
        if (editedText) markMessageEdited(targetId, editedText);
        return { protocol: 'edit', targetId };
      }
      return null;
    }

    const unwrapped = unwrapBaileysMessage(msg.message);
    if (!unwrapped) return null;

    let body = extractTextOnly(unwrapped);
    let mediaUrl = '';
    let mediaType = 'text';
    let mediaName = '';
    let mediaMime = '';
    let downloadedMedia = false;

    if (unwrapped.imageMessage) {
      mediaType = 'image';
      mediaMime = unwrapped.imageMessage.mimetype || 'image/jpeg';
      if (downloadMedia) {
        mediaUrl = await this.downloadMediaSafe(msg, 'image', mediaMime);
        downloadedMedia = Boolean(mediaUrl);
      }
      if (!body && !mediaUrl) body = '[صورة]';
    } else if (unwrapped.videoMessage) {
      mediaType = 'video';
      mediaMime = unwrapped.videoMessage.mimetype || 'video/mp4';
      if (downloadMedia) {
        mediaUrl = await this.downloadMediaSafe(msg, 'video', mediaMime);
        downloadedMedia = Boolean(mediaUrl);
      }
      if (!body) body = '[فيديو]';
    } else if (unwrapped.audioMessage) {
      mediaType = 'audio';
      mediaMime = unwrapped.audioMessage.mimetype || 'audio/ogg';
      if (downloadMedia) {
        mediaUrl = await this.downloadMediaSafe(msg, 'audio', mediaMime);
        downloadedMedia = Boolean(mediaUrl);
      }
      if (!body) body = unwrapped.audioMessage.ptt ? '[رسالة صوتية]' : '[ملف صوتي]';
    } else if (unwrapped.documentMessage) {
      mediaType = 'document';
      mediaMime = unwrapped.documentMessage.mimetype || 'application/octet-stream';
      mediaName = unwrapped.documentMessage.fileName || unwrapped.documentMessage.title || 'مستند';
      if (downloadMedia) {
        mediaUrl = await this.downloadMediaSafe(msg, 'document', mediaMime, mediaName);
        downloadedMedia = Boolean(mediaUrl);
      }
      if (!body) body = `📎 ${mediaName}`;
    } else if (unwrapped.stickerMessage) {
      mediaType = 'sticker';
      mediaMime = unwrapped.stickerMessage.mimetype || 'image/webp';
      if (downloadMedia) {
        mediaUrl = await this.downloadMediaSafe(msg, 'sticker', mediaMime);
        downloadedMedia = Boolean(mediaUrl);
      }
      if (!body) body = '[ملصق]';
    } else if (unwrapped.contactMessage) {
      const cName = unwrapped.contactMessage.displayName || 'جهة اتصال';
      body = body || `📇 جهة اتصال: ${cName}`;
    } else if (unwrapped.contactsArrayMessage) {
      const names = (unwrapped.contactsArrayMessage.contacts || []).map((c) => c.displayName).filter(Boolean);
      body = body || `📇 جهات اتصال: ${names.join('، ')}`;
    } else if (unwrapped.locationMessage) {
      const lat = unwrapped.locationMessage.degreesLatitude;
      const lng = unwrapped.locationMessage.degreesLongitude;
      body = body || `📍 موقع: https://maps.google.com/?q=${lat},${lng}`;
    }

    if (!body && !mediaUrl) return null;

    const waMsgId = msg.key?.id || '';
    const waTimestamp = toTimestampMs(msg.messageTimestamp);
    const identity = this.resolveContactIdentity(remoteJid, msg.key, !msg.key?.fromMe ? msg.pushName : '');
    const initialClass = classifyContactFromContent({
      text: body,
      contactName: identity.name,
      phone: identity.phone,
      mediaType,
      knownSupplierPhones: getKnownSupplierPhones(),
    });
    const customer = findOrCreateCustomer({
      ...identity,
      contactType: initialClass.contactType,
      classificationSource: 'auto',
    });

    if (msg.key?.fromMe) {
      if (waMsgId && this.recentBotMsgIds.has(waMsgId)) {
        this.recentBotMsgIds.delete(waMsgId);
        return { archived: false, duplicateBot: true, downloadedMedia };
      }
      const { inserted } = archiveMessage({
        customerId: customer.id,
        direction: 'out',
        body: body.trim(),
        mediaUrl,
        mediaType,
        mediaName,
        mediaMime,
        waMsgId,
        waTimestamp,
        status: 'sent',
        isAi: 0,
        isHistory: isHistory ? 1 : 0,
      });
      if (inserted && isLive) {
        db.prepare("UPDATE customers SET ai_enabled = 0, updated_at = datetime('now','localtime') WHERE id = ?").run(customer.id);
      }
      return { archived: inserted, direction: 'out', downloadedMedia };
    }

    if (!isLive) {
      const { inserted } = archiveMessage({
        customerId: customer.id,
        direction: 'in',
        body,
        mediaUrl,
        mediaType,
        mediaName,
        mediaMime,
        waMsgId,
        waTimestamp,
        status: 'received',
        isAi: 0,
        isHistory: 1,
      });
      if (inserted && customer.classification_source !== 'manual' && initialClass.contactType !== 'customer') {
        reclassifyContact(customer.id, initialClass.contactType, 'auto');
      }
      return { archived: inserted, direction: 'in', downloadedMedia };
    }

    const res = await this.ingestCustomerMessage({
      customer,
      body,
      mediaUrl,
      mediaType,
      mediaName,
      mediaMime,
      waMsgId,
      waTimestamp,
    });
    return { ...res, downloadedMedia };
  }

  checkAndAcquireAutoReplySlot() {
    const now = Date.now();
    this.autoReplyTimestamps = this.autoReplyTimestamps.filter((t) => now - t < 60_000);
    // Max 18 auto-replies per minute to protect store number cleanly without tricks
    if (this.autoReplyTimestamps.length >= 18) {
      return { allowed: false, waitMs: 0 };
    }
    const minGapMs = this._socketFactory ? 50 : 1200;
    const elapsed = now - this.lastAutoReplyAt;
    const waitMs = elapsed < minGapMs ? minGapMs - elapsed : 0;
    this.lastAutoReplyAt = now + waitMs;
    this.autoReplyTimestamps.push(this.lastAutoReplyAt);
    return { allowed: true, waitMs };
  }

  async ingestCustomerMessage({
    customer,
    body,
    mediaUrl = '',
    mediaType = 'text',
    mediaName = '',
    mediaMime = '',
    waMsgId = '',
    waTimestamp = 0,
  }) {
    const { inserted } = archiveMessage({
      customerId: customer.id,
      direction: 'in',
      body: body || '',
      mediaUrl: mediaUrl || '',
      mediaType: mediaType || 'text',
      mediaName: mediaName || '',
      mediaMime: mediaMime || '',
      waMsgId: waMsgId || '',
      waTimestamp: waTimestamp || Date.now(),
      status: 'received',
      isAi: 0,
      isHistory: 0,
    });

    if (!inserted) {
      return { handled: false, reason: 'duplicate' };
    }

    db.prepare(
      "UPDATE customers SET unread_count = COALESCE(unread_count, 0) + 1, updated_at = datetime('now','localtime') WHERE id = ?"
    ).run(customer.id);

    if (customer.classification_source !== 'manual') {
      const heuristic = classifyContactFromContent({
        text: body,
        contactName: customer.name,
        phone: customer.phone,
        mediaType,
        knownSupplierPhones: getKnownSupplierPhones(),
      });
      if (heuristic.contactType !== 'customer' && heuristic.contactType !== customer.contact_type) {
        customer = reclassifyContact(customer.id, heuristic.contactType, 'auto') || customer;
      }
    }

    if (customer.contact_type && customer.contact_type !== 'customer') {
      return { handled: false, reason: `classified_${customer.contact_type}`, contact_type: customer.contact_type };
    }

    const settings = getSettings();
    const botMode = settings.bot_mode || 'approve';

    if (botMode === 'manual' || !customer.ai_enabled) {
      return { handled: false, reason: 'manual_mode' };
    }

    const result = await processCustomerMessage({ customer, body, mediaUrl, mediaType });
    if (result?.skipReply) {
      return {
        handled: false,
        reason: `classified_${result.contactClassification?.contactType || 'non_customer'}`,
        analysis: result.analysis,
      };
    }

    const shouldAutoSend = botMode === 'auto' && !result.analysis?.needs_red_price;
    if (shouldAutoSend) {
      const rateSlot = this.checkAndAcquireAutoReplySlot();
      if (rateSlot.allowed) {
        if (rateSlot.waitMs > 0) {
          await new Promise((r) => setTimeout(r, rateSlot.waitMs));
        }
        const sendRes = await this.sendMessage(customer, result.replyText, {
          isAi: true,
          analysisJson: JSON.stringify(result.analysis || {}),
        });
        return { handled: true, mode: 'auto', result, message: sendRes.message, delivery: sendRes.delivery };
      }
    }

    const { message: draftMsg } = archiveMessage({
      customerId: customer.id,
      direction: 'out',
      body: result.replyText,
      mediaType: 'text',
      aiAnalysisJson: JSON.stringify(result.analysis || {}),
      status: 'draft',
      isAi: 1,
      waTimestamp: Date.now(),
    });
    return { handled: true, mode: 'draft', result, message: draftMsg };
  }

  resolveOutboundJid(customer) {
    if (customer?.jid && String(customer.jid).includes('@')) {
      return String(customer.jid);
    }
    const clean = normalizePhone(customer?.phone || '');
    return clean ? `${clean}@s.whatsapp.net` : '';
  }

  async sendPayloadToWhatsApp(customer, { text = '', imageBuffer = null, imageMime = 'image/png' } = {}) {
    const settings = getSettings();
    const cleanPhone = normalizePhone(customer?.phone || '');

    // Option A: Official Meta Cloud API
    if (settings.whatsapp_provider === 'cloud_api' && settings.whatsapp_cloud_token && settings.whatsapp_cloud_phone_id) {
      if (!cleanPhone) {
        return { delivered: false, channel: 'cloud_api', error: 'لا يتوفر رقم هاتف صالح لهذه المحادثة', waMsgId: '' };
      }
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${settings.whatsapp_cloud_phone_id}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${settings.whatsapp_cloud_token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: cleanPhone,
            type: 'text',
            text: { body: text },
          }),
        }
      );
      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`خطأ من واجهة واتساب السحابية: ${errBody}`);
      }
      const resJson = await res.json().catch(() => ({}));
      return { delivered: true, channel: 'cloud_api', waMsgId: resJson?.messages?.[0]?.id || '' };
    }

    // Option B: Direct Baileys socket
    if (this.sock && this.status === 'connected') {
      const jid = this.resolveOutboundJid(customer);
      if (!jid) {
        return { delivered: false, channel: 'baileys', error: 'لا يتوفر رقم أو معرّف محادثة للإرسال', waMsgId: '' };
      }
      const payload = imageBuffer
        ? { image: imageBuffer, mimetype: imageMime || 'image/png', caption: text || '' }
        : { text };
      const sent = await this.sock.sendMessage(jid, payload);
      const waMsgId = sent?.key?.id || '';
      if (waMsgId) {
        this.recentBotMsgIds.add(waMsgId);
        if (this.recentBotMsgIds.size > 200) {
          const first = this.recentBotMsgIds.values().next().value;
          if (first) this.recentBotMsgIds.delete(first);
        }
      }
      return { delivered: true, channel: 'baileys', waMsgId };
    }

    return {
      delivered: false,
      channel: 'offline',
      error: 'واتساب غير متصل حالياً — تحقق من حالة الربط ثم أعد الإرسال',
      waMsgId: '',
    };
  }

  async sendMessage(
    customer,
    text,
    { isAi = false, analysisJson = '', manualLaunch = false, imageBuffer = null, imageMime = 'image/png', mediaUrl = '' } = {}
  ) {
    if (manualLaunch) {
      const { message: manualMsg } = archiveMessage({
        customerId: customer.id,
        direction: 'out',
        body: text,
        mediaUrl,
        mediaType: mediaUrl || imageBuffer ? 'image' : 'text',
        aiAnalysisJson: analysisJson,
        waMsgId: '',
        waTimestamp: Date.now(),
        status: 'manual_pending',
        isAi: isAi ? 1 : 0,
        createdAt: formatLocalDateTime(Date.now()),
      });
      return {
        message: manualMsg,
        delivery: { delivered: false, channel: 'manual_pending', waMsgId: '' },
      };
    }

    // P1-E1 & P1-E2: Start as 'pending', then set 'sent' ONLY if delivered===true, otherwise 'failed'
    const { message: pendingRow } = archiveMessage({
      customerId: customer.id,
      direction: 'out',
      body: text,
      mediaUrl,
      mediaType: mediaUrl || imageBuffer ? 'image' : 'text',
      aiAnalysisJson: analysisJson,
      waMsgId: '',
      waTimestamp: Date.now(),
      status: 'pending',
      isAi: isAi ? 1 : 0,
      createdAt: formatLocalDateTime(Date.now()),
    });

    let delivery = { delivered: false, channel: 'offline', error: '', waMsgId: '' };
    try {
      delivery = await this.sendPayloadToWhatsApp(customer, { text, imageBuffer, imageMime });
    } catch (err) {
      delivery = { delivered: false, channel: 'error', error: err.message, waMsgId: '' };
    }

    const finalStatus = delivery.delivered ? 'sent' : 'failed';
    const sendError = delivery.delivered ? '' : (delivery.error || 'فشل الإرسال لعدم اتصال واتساب');
    db.prepare('UPDATE messages SET status = ?, wa_msg_id = ?, send_error = ? WHERE id = ?').run(
      finalStatus,
      delivery.waMsgId || '',
      sendError,
      pendingRow.id
    );
    db.prepare("UPDATE customers SET updated_at = datetime('now','localtime') WHERE id = ?").run(customer.id);
    const saved = db.prepare('SELECT * FROM messages WHERE id = ?').get(pendingRow.id);
    return { message: saved, delivery };
  }

  async approveDraft(messageId, editedBody = null, { manualLaunch = false } = {}) {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    if (!msg) throw new Error('المسودة غير موجودة');
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(msg.customer_id);
    if (!customer) throw new Error('جهة الاتصال غير موجودة');
    const finalText = editedBody !== null && editedBody !== undefined ? editedBody : msg.body;

    if (manualLaunch) {
      db.prepare("UPDATE messages SET body = ?, status = 'manual_pending', send_error = '' WHERE id = ?").run(finalText, messageId);
      const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
      return { message: updated, delivery: { delivered: false, channel: 'manual_pending', waMsgId: '' } };
    }

    db.prepare("UPDATE messages SET body = ?, status = 'pending', send_error = '' WHERE id = ?").run(finalText, messageId);

    let delivery = { delivered: false, channel: 'offline', error: '', waMsgId: '' };
    try {
      delivery = await this.sendPayloadToWhatsApp(customer, { text: finalText });
    } catch (err) {
      delivery = { delivered: false, channel: 'error', error: err.message, waMsgId: '' };
    }

    const finalStatus = delivery.delivered ? 'sent' : 'failed';
    const sendError = delivery.delivered ? '' : (delivery.error || 'فشل الإرسال لعدم اتصال واتساب');
    db.prepare("UPDATE messages SET status = ?, wa_msg_id = COALESCE(NULLIF(?, ''), wa_msg_id), send_error = ? WHERE id = ?")
      .run(finalStatus, delivery.waMsgId || '', sendError, messageId);
    const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    return { message: updated, delivery };
  }

  async retryMessage(messageId) {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    if (!msg) {
      const err = new Error('الرسالة غير موجودة');
      err.statusCode = 404;
      throw err;
    }
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(msg.customer_id);
    if (!customer) {
      const err = new Error('جهة الاتصال غير موجودة');
      err.statusCode = 404;
      throw err;
    }

    db.prepare("UPDATE messages SET status = 'pending', send_error = '' WHERE id = ?").run(messageId);
    let imageBuffer = null;
    if (msg.media_type === 'image' && msg.media_url && msg.media_url.startsWith('/uploads/')) {
      const filePath = path.join(UPLOADS_DIR, path.basename(msg.media_url));
      if (fs.existsSync(filePath)) {
        imageBuffer = fs.readFileSync(filePath);
      }
    }

    let delivery = { delivered: false, channel: 'offline', error: '', waMsgId: '' };
    try {
      delivery = await this.sendPayloadToWhatsApp(customer, {
        text: msg.body || '',
        imageBuffer,
        imageMime: msg.media_mime || 'image/png',
      });
    } catch (err) {
      delivery = { delivered: false, channel: 'error', error: err.message, waMsgId: '' };
    }

    const finalStatus = delivery.delivered ? 'sent' : 'failed';
    const sendError = delivery.delivered ? '' : (delivery.error || 'فشل الإرسال لعدم اتصال واتساب');
    db.prepare("UPDATE messages SET status = ?, wa_msg_id = COALESCE(NULLIF(?, ''), wa_msg_id), send_error = ? WHERE id = ?")
      .run(finalStatus, delivery.waMsgId || '', sendError, messageId);
    const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    return { message: updated, delivery };
  }
}

export const whatsappManager = new WhatsAppManager();
