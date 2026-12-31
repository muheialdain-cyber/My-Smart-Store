import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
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
    this.status = 'disconnected'; // disconnected | connecting | qr_ready | pairing_code_ready | connected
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
      const lid = c?.lid || '';
      const pn = c?.phoneNumber || (!id.endsWith('@lid') ? id : '');
      const name = c?.name || c?.notify || c?.verifiedName || '';
      if (lid && pn) {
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
    let jid = remoteJid || '';
    if (jid.endsWith('@lid')) {
      const mapped = key?.senderPn || this.lidToPnMap.get(jid);
      if (mapped) {
        jid = mapped.includes('@') ? mapped : `${normalizePhone(mapped)}@s.whatsapp.net`;
      }
    }
    const phone = normalizePhone(jid) || normalizePhone(remoteJid);
    const name =
      (fallbackName && fallbackName.trim()) ||
      this.contactNamesMap.get(jid) ||
      this.contactNamesMap.get(remoteJid) ||
      '';
    return { phone, jid, name };
  }

  async connect({ pairingPhone = '' } = {}) {
    const cleanPairingPhone = normalizePhone(pairingPhone);
    if (cleanPairingPhone && this.status !== 'connected') {
      await this.disconnect(true);
    } else if (this.status === 'connecting' || this.status === 'connected') {
      return this.getStatus();
    }

    this.shouldReconnect = true;
    this.status = 'connecting';
    this.lastError = '';
    this.qrDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = cleanPairingPhone;

    try {
      const { state, saveCreds } = await useMultiFileAuthState(WA_AUTH_DIR);
      let version;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = [2, 3000, 1015901307];
      }

      const sock = makeWASocket({
        version,
        auth: state,
        logger,
        printQRInTerminal: false,
        browser: cleanPairingPhone ? ['Ubuntu', 'Chrome', '20.0.0'] : ['My Smart Store', 'Chrome', '131.0.0'],
        syncFullHistory: true,
      });

      this.sock = sock;
      let pairingRequested = false;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('contacts.upsert', (contacts) => this.cacheContacts(contacts));
      sock.ev.on('contacts.update', (contacts) => this.cacheContacts(contacts));
      sock.ev.on('chats.phoneNumberShare', ({ lid, jid }) => {
        if (lid && jid) this.lidToPnMap.set(lid, jid);
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // If linking via 8-character Phone Pairing Code (ideal for linking on the SAME phone!)
        if (cleanPairingPhone && !sock.authState.creds.registered && !pairingRequested && (qr || connection === 'connecting')) {
          pairingRequested = true;
          setTimeout(async () => {
            try {
              if (!this.sock || this.sock !== sock) return;
              const rawCode = await sock.requestPairingCode(cleanPairingPhone);
              const formatted = rawCode ? (rawCode.match(/.{1,4}/g)?.join('-') || rawCode) : '';
              this.pairingCode = formatted;
              this.qrDataUrl = '';
              this.status = 'pairing_code_ready';
              console.log('[WhatsApp] Pairing code generated for phone:', cleanPairingPhone);
            } catch (e) {
              this.lastError = `تعذر إصدار كود الربط: ${e.message}`;
              this.status = 'disconnected';
            }
          }, 3000);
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
          this.status = 'connected';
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
          const loggedOut = code === DisconnectReason.loggedOut || code === 403;
          this.sock = null;
          this.qrDataUrl = '';
          if (loggedOut) {
            this.status = 'disconnected';
            this.shouldReconnect = false;
            this.reconnectAttempts = 0;
            this.phoneInfo = null;
            this.pairingCode = '';
            // Auto-clear expired/logged-out auth files so the next QR or pairing-code attempt works immediately
            try {
              fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
              fs.mkdirSync(WA_AUTH_DIR, { recursive: true });
            } catch {
              // ignore
            }
            this.lastError =
              code === 403
                ? 'تم رفض الجلسة من واتساب (403). يرجى تغيير الرقم أو إعادة الربط بعد قليل.'
                : 'تم تسجيل الخروج من واتساب. يرجى إعادة الربط مجدداً.';
          } else if (this.shouldReconnect) {
            this.status = 'connecting';
            const delayMs =
              code === 515 || code === DisconnectReason.restartRequired
                ? 500
                : Math.min(30000, 1000 * 2 ** Math.min(this.reconnectAttempts++, 5));
            setTimeout(() => this.connect({ pairingPhone: '' }), delayMs);
          } else {
            this.status = 'disconnected';
          }
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        const isLive = type === 'notify';
        for (const msg of messages) {
          try {
            await this.handleIncomingBaileysMessage(msg, { isLive });
          } catch (err) {
            console.error('[WhatsApp] Error handling message:', err.message);
          }
        }
      });

      sock.ev.on('messages.update', (updates) => {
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
          } catch {
            // ignore
          }
        }
      });

      sock.ev.on('messages.delete', (del) => {
        if (del && 'keys' in del && Array.isArray(del.keys)) {
          for (const k of del.keys) {
            if (k?.id) markMessageRevoked(k.id);
          }
        }
      });

      sock.ev.on('messaging-history.set', async ({ contacts, chats, messages }) => {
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

      // Wait briefly so the HTTP response immediately includes the 8-char pairing code or QR image
      if (cleanPairingPhone) {
        const deadline = Date.now() + 14000;
        while (Date.now() < deadline && !this.pairingCode && !this.lastError && this.status !== 'connected') {
          await new Promise((r) => setTimeout(r, 350));
        }
      } else {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !this.qrDataUrl && !this.lastError && this.status !== 'connected') {
          await new Promise((r) => setTimeout(r, 300));
        }
      }

      return this.getStatus();
    } catch (err) {
      this.status = 'disconnected';
      this.lastError = err.message;
      throw err;
    }
  }

  async disconnect(clearAuth = false) {
    this.shouldReconnect = false;
    try {
      if (this.sock) {
        if (clearAuth) await this.sock.logout().catch(() => {});
        this.sock.end(undefined);
      }
    } catch {
      // ignore
    }
    this.sock = null;
    this.status = 'disconnected';
    this.qrDataUrl = '';
    this.pairingCode = '';
    this.pairingPhone = '';
    this.phoneInfo = null;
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

    // Handle protocol messages (remote Delete for Everyone / Message Edit) BEFORE skipping anything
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
        // Human handoff detection: pause AI for this chat when store owner replies directly from phone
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
    // 1. Archive incoming message (deduplicated by wa_msg_id)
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

    db.prepare("UPDATE customers SET updated_at = datetime('now','localtime') WHERE id = ?").run(customer.id);

    // Ensure heuristic contact classification runs even when bot is in manual mode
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

    // Never send customer bot replies to suppliers or personal/other chats
    if (customer.contact_type && customer.contact_type !== 'customer') {
      return { handled: false, reason: `classified_${customer.contact_type}`, contact_type: customer.contact_type };
    }

    const settings = getSettings();
    const botMode = settings.bot_mode || 'approve';

    // Respect global manual pause or per-customer AI handoff
    if (botMode === 'manual' || !customer.ai_enabled) {
      return { handled: false, reason: 'manual_mode' };
    }

    // 2. Run AI analysis & pricing engine
    const result = await processCustomerMessage({ customer, body, mediaUrl, mediaType });
    if (result?.skipReply) {
      return {
        handled: false,
        reason: `classified_${result.contactClassification?.contactType || 'non_customer'}`,
        analysis: result.analysis,
      };
    }

    // 3. Decide: auto-send vs save as approval draft
    const shouldAutoSend = botMode === 'auto' && !result.analysis?.needs_red_price;

    if (shouldAutoSend) {
      const sendRes = await this.sendMessage(customer, result.replyText, {
        isAi: true,
        analysisJson: JSON.stringify(result.analysis || {}),
      });
      return { handled: true, mode: 'auto', result, message: sendRes.message };
    } else {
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
  }

  async sendTextToWhatsApp(customer, text) {
    const settings = getSettings();

    // Option A: Official Meta Cloud API
    if (settings.whatsapp_provider === 'cloud_api' && settings.whatsapp_cloud_token && settings.whatsapp_cloud_phone_id) {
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
            to: normalizePhone(customer.phone),
            type: 'text',
            text: { body: text },
          }),
        }
      );
      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Meta Cloud API error: ${errBody}`);
      }
      const resJson = await res.json().catch(() => ({}));
      return { delivered: true, channel: 'cloud_api', waMsgId: resJson?.messages?.[0]?.id || '' };
    }

    // Option B: Direct Baileys socket
    if (this.sock && this.status === 'connected') {
      const jid = customer.jid || `${normalizePhone(customer.phone)}@s.whatsapp.net`;
      await this.sock.sendPresenceUpdate('composing', jid).catch(() => {});
      await new Promise((r) => setTimeout(r, 900));
      const sent = await this.sock.sendMessage(jid, { text });
      const waMsgId = sent?.key?.id || '';
      if (waMsgId) {
        this.recentBotMsgIds.add(waMsgId);
        if (this.recentBotMsgIds.size > 200) {
          const first = this.recentBotMsgIds.values().next().value;
          if (first) this.recentBotMsgIds.delete(first);
        }
      }
      await this.sock.sendPresenceUpdate('paused', jid).catch(() => {});
      return { delivered: true, channel: 'baileys', waMsgId };
    }

    // Local / Offline mode (recorded in app chat even when WhatsApp is not paired yet)
    return { delivered: false, channel: 'local_only', waMsgId: '' };
  }

  async sendMessage(customer, text, { isAi = false, analysisJson = '' } = {}) {
    let delivery = { delivered: false, channel: 'local_only', waMsgId: '' };
    try {
      delivery = await this.sendTextToWhatsApp(customer, text);
    } catch (err) {
      console.error('[WhatsApp] Send failed:', err.message);
      delivery = { delivered: false, channel: 'error', error: err.message, waMsgId: '' };
    }

    const { message: saved } = archiveMessage({
      customerId: customer.id,
      direction: 'out',
      body: text,
      mediaType: 'text',
      aiAnalysisJson: analysisJson,
      waMsgId: delivery.waMsgId || '',
      waTimestamp: Date.now(),
      status: 'sent',
      isAi: isAi ? 1 : 0,
      createdAt: formatLocalDateTime(Date.now()),
    });

    db.prepare("UPDATE customers SET updated_at = datetime('now','localtime') WHERE id = ?").run(customer.id);
    return { message: saved, delivery };
  }

  async approveDraft(messageId, editedBody = null) {
    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    if (!msg) throw new Error('المسودة غير موجودة');
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(msg.customer_id);
    const finalText = editedBody !== null && editedBody !== undefined ? editedBody : msg.body;

    let delivery = { delivered: false, channel: 'local_only', waMsgId: '' };
    try {
      delivery = await this.sendTextToWhatsApp(customer, finalText);
    } catch (err) {
      delivery = { delivered: false, channel: 'error', error: err.message, waMsgId: '' };
    }

    db.prepare("UPDATE messages SET body = ?, status = 'sent', wa_msg_id = COALESCE(NULLIF(?, ''), wa_msg_id) WHERE id = ?")
      .run(finalText, delivery.waMsgId || '', messageId);
    const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(messageId);
    return { message: updated, delivery };
  }
}

export const whatsappManager = new WhatsAppManager();
