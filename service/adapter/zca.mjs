// Real zca-js adapter (canonical npm `zca-js` 2.4.0, MIT,
// github.com/RFS-ADRENO/zca-js — unofficial: account lock/ban risk, one
// web listener per account, protocol can break without notice).
// Use a dedicated secondary Zalo account for the bot, never the main number.
//
// The zca module is loaded lazily and only in BOT_MODE=zca; tests inject a
// fake factory ({ Zalo, ThreadType }) and never touch real Zalo.
// Session credentials { cookie, imei, userAgent } persist under sessionDir
// (outside Git), file mode 0600, atomic replace. QR payloads are secrets:
// they go only to the transient admin channel callback, never to logs.
import {
  existsSync, readFileSync, writeFileSync, renameSync, mkdirSync,
  unlinkSync, chmodSync,
} from 'node:fs';
import { join } from 'node:path';
import { acquireLock, backoffDelayMs, MAX_RECONNECT_ATTEMPTS } from './adapter.mjs';
import { imageMetadataGetter } from './image-metadata.mjs';

export const ZCA_JS_VERSION = '2.4.0';
export const ZCA_JS_LICENSE = 'MIT';

// Must match zca-js's own default: Zalo's login page does not serve an API
// login version to the mobile Chrome UA (verified live 2026-12-16:
// "Cannot get API login version"), while the desktop Firefox UA works.
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) '
  + 'Gecko/20100101 Firefox/133.0';

/** Extract {url, fileName?, size?} from a zca attachment content object. */
export function extractAttachment(content) {
  if (!content || typeof content !== 'object') return null;
  const url = content.href || content.url || content.thumb || null;
  if (!url || typeof url !== 'string') return null;
  let size;
  let fileName = typeof content.title === 'string' && content.title ? content.title : undefined;
  if (typeof content.params === 'string') {
    try {
      const params = JSON.parse(content.params);
      const rawSize = params.fileSize ?? params.size ?? params.totalSize;
      if (Number.isFinite(Number(rawSize)) && Number(rawSize) > 0) size = Number(rawSize);
      if (!fileName && typeof params.fileName === 'string') fileName = params.fileName;
    } catch { /* params is opaque; size stays unknown */ }
  }
  if (Number.isFinite(Number(content.size)) && Number(content.size) > 0) size = Number(content.size);
  return { url, ...(fileName ? { fileName } : {}), ...(size ? { size } : {}) };
}

/**
 * Normalize a zca listener message to the core event shape, or null when it
 * must be ignored (group, own message, unknown thread type).
 * Event: { eventId, zaloUserId, text, isGroup:false, isOwn:false, at,
 *          displayName?, attachment?: {url, fileName?, size?} }
 * displayName comes from data.dName when Zalo provides it (sender's Zalo
 * display name, for admin conversation reporting; never message text).
 */
export function normalizeZcaMessage(message, ThreadType = { User: 0, Group: 1 }) {
  if (!message || message.isSelf) return null;
  if (message.type !== ThreadType.User) return null; // private messages only
  const data = message.data ?? {};
  const zaloUserId = String(message.threadId ?? data.uidFrom ?? '');
  if (!zaloUserId) return null;
  const content = data.content;
  const attachment = typeof content === 'string' ? null : extractAttachment(content);
  const displayName = typeof data.dName === 'string' && data.dName.trim()
    ? data.dName.trim().slice(0, 100) : null;
  return {
    eventId: data.msgId ? `zca:${data.msgId}` : (data.cliMsgId ? `zca:${data.cliMsgId}` : null),
    zaloUserId,
    ...(displayName ? { displayName } : {}),
    text: typeof content === 'string' ? content : '',
    isGroup: false,
    isOwn: false,
    at: (() => {
      const ts = Number(data.ts);
      const d = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
      return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    })(),
    ...(attachment ? { attachment } : {}),
  };
}

export class ZcaJsAdapter {
  constructor({
    sessionDir = './session', logger = null, zcaFactory = null,
    userAgent = DEFAULT_USER_AGENT, sleepFn = null, onQr = null,
    maxReconnectAttempts = MAX_RECONNECT_ATTEMPTS,
  } = {}) {
    this.capabilities = { buttons: false };
    this.state = 'disconnected';
    this.sessionDir = sessionDir;
    this.logger = logger;
    this.zcaFactory = zcaFactory; // async () => ({ Zalo, ThreadType })
    this.userAgent = userAgent;
    this.sleepFn = sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.onQr = onQr; // async ({qrPayload, qrPath}) -> transient admin channel
    this.maxReconnectAttempts = maxReconnectAttempts;
    this.messageHandlers = [];
    this.stateHandlers = [];
    this.api = null;
    this.zalo = null;
    this.ThreadType = { User: 0, Group: 1 };
    this.lock = null;
    this.seenEventIds = new Set();
    this.reconnectAttempts = 0;
    this.reconnectPending = false;
    this.stopped = true;
    this.generation = 0; // invalidates stale reconnect/login completions
    this.loginPromise = null;
  }

  onMessage(h) { this.messageHandlers.push(h); }
  onStateChange(h) { this.stateHandlers.push(h); }
  setState(s) {
    if (this.state === s) return;
    this.state = s;
    for (const h of this.stateHandlers) h(s);
  }

  get sessionPath() { return join(this.sessionDir, 'session.json'); }
  get qrPath() { return join(this.sessionDir, 'qr.png'); }

  #acquireLock() {
    if (this.lock) return true; // already ours (e.g. re-login after logout)
    mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
    this.lock = acquireLock(this.sessionDir);
    return Boolean(this.lock);
  }
  #releaseLock() {
    this.lock?.release();
    this.lock = null;
  }

  async #loadZalo() {
    if (this.zalo) return this.zalo;
    const mod = this.zcaFactory ? await this.zcaFactory() : await import('zca-js');
    if (mod.ThreadType) this.ThreadType = mod.ThreadType;
    this.zalo = new mod.Zalo({
      selfListen: false, checkUpdate: false, logging: false, imageMetadataGetter,
    });
    return this.zalo;
  }

  loadSession() {
    try {
      if (!existsSync(this.sessionPath)) return null;
      const parsed = JSON.parse(readFileSync(this.sessionPath, 'utf8'));
      if (!parsed?.cookie || !parsed?.imei || !parsed?.userAgent) return null;
      return { cookie: parsed.cookie, imei: parsed.imei, userAgent: parsed.userAgent };
    } catch {
      return null; // corrupt session: needs QR again, never crash-loop
    }
  }

  saveSession(credentials) {
    if (!credentials?.cookie || !credentials?.imei || !credentials?.userAgent) return false;
    mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.sessionPath}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      cookie: credentials.cookie, imei: credentials.imei, userAgent: credentials.userAgent,
    }), { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* mode only applies on create */ }
    renameSync(tmp, this.sessionPath); // atomic on same filesystem
    try { chmodSync(this.sessionPath, 0o600); } catch { /* best effort */ }
    return true;
  }

  clearSession() {
    for (const path of [this.sessionPath, this.qrPath]) {
      try { unlinkSync(path); } catch { /* already gone */ }
    }
  }

  #persistFromApi(api) {
    try {
      const ctx = api.getContext?.();
      if (!ctx) return;
      const cookie = typeof ctx.cookie?.toJSON === 'function'
        ? ctx.cookie.toJSON() : ctx.cookie;
      this.saveSession({ cookie, imei: ctx.imei, userAgent: ctx.userAgent ?? this.userAgent });
    } catch { /* session persist is best-effort; QR can be rescanned */ }
  }

  #attach(api) {
    // Stop the previous listener first: reconnect must not leave two
    // listeners delivering duplicates / racing reconnect schedules.
    if (this.api && this.api !== api) {
      try { this.api.listener?.stop?.(); } catch { /* already stopped */ }
    }
    this.api = api;
    const listener = api.listener;
    listener.on('message', (message) => {
      const event = normalizeZcaMessage(message, this.ThreadType);
      if (!event) return;
      if (event.eventId) {
        if (this.seenEventIds.has(event.eventId)) return; // duplicate delivery
        this.seenEventIds.add(event.eventId);
        if (this.seenEventIds.size > 1000) {
          this.seenEventIds.delete(this.seenEventIds.values().next().value);
        }
      }
      for (const h of this.messageHandlers) {
        Promise.resolve(h(event)).catch(() => {
          this.logger?.warn('Xử lý tin Zalo thất bại');
        });
      }
    });
    listener.on('connected', () => {
      this.reconnectAttempts = 0;
      this.setState('active');
    });
    const onDown = () => this.#scheduleReconnect();
    listener.on('closed', onDown);
    listener.on('disconnected', onDown);
    listener.on('error', () => {
      this.logger?.warn('Listener Zalo báo lỗi, sẽ thử kết nối lại');
      this.#scheduleReconnect();
    });
    listener.start({ retryOnClose: false }); // own supervisor below
    this.setState('active');
  }

  /** Reconnect supervisor: exponential backoff with cap, bounded attempts,
   * then needs-relogin (admin rescans QR) instead of looping forever. */
  #scheduleReconnect() {
    if (this.stopped || this.state === 'needs-relogin' || this.reconnectPending) return;
    this.reconnectPending = true;
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      this.setState('needs-relogin');
      this.logger?.warn('Mất kết nối Zalo quá số lần thử lại, cần đăng nhập QR lại');
      return;
    }
    this.setState('lost');
    const attempt = this.reconnectAttempts;
    this.reconnectAttempts += 1;
    const generation = this.generation;
    this.sleepFn(backoffDelayMs(attempt)).then(async () => {
      this.reconnectPending = false;
      if (this.stopped || generation !== this.generation) return;
      const ok = await this.#loginWithSession().catch(() => false);
      if (!ok && !this.stopped && generation === this.generation) this.#scheduleReconnect();
    }).catch(() => { this.reconnectPending = false; });
  }

  async #loginWithSession() {
    const session = this.loadSession();
    if (!session) { this.setState('needs-relogin'); return false; }
    const zalo = await this.#loadZalo();
    const api = await zalo.login(session);
    this.#persistFromApi(api);
    this.#attach(api);
    return true;
  }

  /** Connect with a saved session; without one, report needs-relogin and
   * wait for an admin request_qr command. Never opens a QR by itself. */
  async connect() {
    if (!this.#acquireLock()) {
      throw new Error('Đã có một tiến trình bot đang giữ phiên Zalo (khóa listener)');
    }
    this.stopped = false;
    this.generation += 1;
    this.setState('connecting');
    try {
      const ok = await this.#loginWithSession();
      if (!ok) this.setState('needs-relogin');
      return { connected: ok, needsQr: !ok };
    } catch {
      this.setState('needs-relogin');
      this.logger?.warn('Đăng nhập bằng phiên đã lưu thất bại, cần quét QR lại');
      return { connected: false, needsQr: true };
    }
  }

  /**
   * Start QR login. Resolves as soon as the first QR is generated with
   * { qrPayload, qrPath, qrDelivered } so the poller can push it to the
   * transient admin channel; the login itself continues in the background
   * (this.loginPromise) and attaches the listener after the scan.
   */
  async startQrLogin({ onQr } = {}) {
    if (!this.#acquireLock()) {
      throw new Error('Đã có một tiến trình bot đang giữ phiên Zalo (khóa listener)');
    }
    this.stopped = false;
    this.generation += 1;
    const generation = this.generation;
    this.setState('waiting-qr');
    mkdirSync(this.sessionDir, { recursive: true, mode: 0o700 });
    const zalo = await this.#loadZalo();
    const deliver = onQr ?? this.onQr;
    let resolveQr;
    const qrReady = new Promise((resolve) => { resolveQr = resolve; });
    let qrPayload = null;
    let qrDelivery = null; // Promise<boolean> for the first QR delivery
    const callback = (event) => {
      // LoginQRCallbackEventType: 0 generated, 1 expired, 2 scanned,
      // 3 declined, 4 got login info.
      if (event?.type === 0) {
        const rawQr = event.data?.image ?? event.data?.code ?? null;
        // zca-js strips the data: prefix; admin UI renders data URLs only.
        qrPayload = rawQr && !String(rawQr).startsWith('data:')
          ? `data:image/png;base64,${rawQr}` : rawQr;
        event.actions?.saveToFile?.(this.qrPath)?.catch?.(() => {});
        if (qrPayload && deliver) {
          // Track delivery: if pushing the QR to the admin channel fails,
          // qrDelivered must be false so the poller retries the push
          // instead of acking a command whose QR nobody can see.
          const delivery = Promise.resolve(deliver({ qrPayload, qrPath: this.qrPath }))
            .then(() => true, () => false);
          if (!qrDelivery) qrDelivery = delivery;
        }
        resolveQr(qrPayload);
      } else if (event?.type === 1) {
        event.actions?.retry?.(); // expired QR: ask zca-js for a fresh one
      } else if (event?.type === 3) {
        this.setState('needs-relogin');
      } else if (event?.type === 4 && event.data) {
        this.saveSession({
          cookie: event.data.cookie, imei: event.data.imei,
          userAgent: event.data.userAgent ?? this.userAgent,
        });
      }
    };
    this.loginPromise = (async () => {
      try {
        const api = await zalo.loginQR(
          { qrPath: this.qrPath, userAgent: this.userAgent }, callback);
        if (this.stopped || generation !== this.generation) return false;
        this.#persistFromApi(api);
        this.reconnectAttempts = 0;
        this.#attach(api);
        this.logger?.info('Đăng nhập Zalo bằng QR thành công');
        return true;
      } catch (err) {
        if (!this.stopped && generation === this.generation) {
          this.setState('needs-relogin');
          this.logger?.warn('Đăng nhập QR chưa thành công, cần yêu cầu QR lại',
            { error: String(err?.code ?? err?.name ?? 'unknown').slice(0, 80) });
        }
        resolveQr(null);
        return false;
      }
    })();
    const payload = await Promise.race([
      qrReady,
      this.loginPromise.then(() => qrPayload),
      // Never hang the poll loop forever waiting for a QR that never comes.
      this.sleepFn(60 * 1000).then(() => null),
    ]);
    if (!payload) throw new Error('Chưa tạo được QR đăng nhập Zalo');
    const qrDelivered = deliver ? await (qrDelivery ?? Promise.resolve(false)) : false;
    return { qrPayload: payload, qrPath: this.qrPath, qrDelivered };
  }

  async sendText(zaloUserId, text) {
    if (!this.api) throw new Error('Bot chưa đăng nhập Zalo');
    return this.api.sendMessage({ msg: String(text) }, String(zaloUserId), this.ThreadType.User);
  }

  /** Send text with attachments (file paths or {data, filename, metadata}). */
  async sendAttachment(zaloUserId, { msg = '', attachments } = {}) {
    if (!this.api) throw new Error('Bot chưa đăng nhập Zalo');
    return this.api.sendMessage(
      { msg: String(msg), attachments }, String(zaloUserId), this.ThreadType.User);
  }

  /** Admin logout: end the Zalo session, wipe saved credentials, and report
   * needs-relogin. The process keeps the listener lock so no second bot can
   * grab the account; a later request_qr logs in again. */
  async logout() {
    this.generation += 1;
    try { this.api?.listener?.stop?.(); } catch { /* already stopped */ }
    try { await this.api?.logout?.(); } catch { /* session may already be dead */ }
    this.api = null;
    this.clearSession();
    this.setState('needs-relogin');
    this.logger?.info('Đã đăng xuất Zalo theo lệnh admin, cần quét QR lại để chạy tiếp');
    return { ok: true };
  }

  async disconnect() {
    this.stopped = true;
    this.generation += 1;
    try { this.api?.listener?.stop?.(); } catch { /* already stopped */ }
    this.api = null;
    this.setState('disconnected');
    this.#releaseLock();
  }
}
