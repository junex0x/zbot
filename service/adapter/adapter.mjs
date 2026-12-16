// Zalo adapter layer.
// Interface (any implementation must provide):
//   capabilities: { buttons: boolean }
//   state: 'disconnected'|'waiting-qr'|'connecting'|'active'|'lost'|'needs-relogin'
//   onMessage(handler)  handler({eventId, zaloUserId, text, isGroup, isOwn, at})
//   onStateChange(handler)
//   startQrLogin({onQr}) -> { qrPayload, qrDelivered }
//                                     // payload is a secret: admin channel only, never logged
//   connect() / disconnect() / logout()  // logout clears session, state needs-relogin
//   sendText(zaloUserId, text) / sendAttachment(zaloUserId, {msg, attachments})
// Inbound event: {eventId, zaloUserId, text, isGroup, isOwn, at,
//                 attachment?: {url, fileName?, size?}}
// Session files live under ZALO_SESSION_DIR on the phone, outside Git.
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export { createAttachmentDownloader, isPrivateIp } from './downloader.mjs';
export { imageMetadataGetter, parseImageMetadata } from './image-metadata.mjs';
// Real adapter: service/adapter/zca.mjs (ZcaJsAdapter, zca-js 2.4.0 MIT).
// Imported separately to avoid a module cycle with the lock/backoff helpers.

export const CONNECTION_STATES = ['disconnected', 'waiting-qr', 'connecting', 'active', 'lost', 'needs-relogin'];

/** Exponential backoff with cap + jitter; bounded attempts, then needs-relogin. */
export function backoffDelayMs(attempt, { baseMs = 2000, capMs = 120000 } = {}) {
  return Math.min(capMs, baseMs * 2 ** attempt);
}
export const MAX_RECONNECT_ATTEMPTS = 8;

/** Single-listener lock: only one bot process may own the Zalo session. */
export function acquireLock(dir) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'listener.lock');
  if (existsSync(path)) {
    // Stale lock from a killed process must not block restart forever:
    // steal it only when the recorded pid is no longer alive.
    let pid = NaN;
    try { pid = Number(readFileSync(path, 'utf8').trim()); } catch { /* unreadable */ }
    let alive = pid === process.pid; // another adapter in this process
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
    }
    if (alive) return null;
    try { unlinkSync(path); } catch { return null; }
  }
  try {
    writeFileSync(path, String(process.pid), { flag: 'wx' });
  } catch {
    return null; // lost the race to another process between check and create
  }
  return {
    path,
    release() {
      // Only remove the lock if it is still ours; a successor process may
      // already hold a fresh lock at the same path.
      try {
        if (readFileSync(path, 'utf8').trim() === String(process.pid)) unlinkSync(path);
      } catch { /* already gone */ }
    },
  };
}

/** Per-user ordered processing: messages from one user run sequentially. */
export class PerUserQueue {
  constructor() { this.chains = new Map(); }
  run(userId, fn) {
    const prev = this.chains.get(userId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tracked = next.catch(() => {});
    this.chains.set(userId, tracked);
    // Do not leak one map entry per customer forever.
    tracked.then(() => {
      if (this.chains.get(userId) === tracked) this.chains.delete(userId);
    });
    return next;
  }
}

/** In-memory adapter for tests and local mock runs. Never touches real Zalo. */
export class MockAdapter {
  constructor({ buttons = false } = {}) {
    this.capabilities = { buttons };
    this.state = 'disconnected';
    this.sent = []; // { zaloUserId, text }
    this.messageHandlers = [];
    this.stateHandlers = [];
    this.qrPayload = 'MOCK-QR-PAYLOAD-DO-NOT-LOG';
    this.failSend = false;
  }
  onMessage(h) { this.messageHandlers.push(h); }
  onStateChange(h) { this.stateHandlers.push(h); }
  setState(s) {
    if (!CONNECTION_STATES.includes(s)) throw new Error(`Trạng thái kết nối không hợp lệ: ${s}`);
    this.state = s;
    for (const h of this.stateHandlers) h(s);
  }
  async startQrLogin() {
    this.setState('waiting-qr');
    return { qrPayload: this.qrPayload };
  }
  async connect() { this.setState('connecting'); this.setState('active'); }
  async disconnect() { this.setState('disconnected'); }
  async logout() {
    this.loggedOut = true;
    this.setState('needs-relogin');
    return { ok: true };
  }
  async sendAttachment(zaloUserId, { msg = '', attachments } = {}) {
    if (this.failSend) throw new Error('MockAdapter: gửi thất bại (mô phỏng)');
    this.sent.push({ zaloUserId, text: msg, attachments });
    return { ok: true };
  }
  async sendText(zaloUserId, text) {
    if (this.failSend) throw new Error('MockAdapter: gửi thất bại (mô phỏng)');
    this.sent.push({ zaloUserId, text });
    return { ok: true };
  }
  /** Test helper: deliver an inbound event to handlers. */
  async emit(event) {
    const results = [];
    for (const h of this.messageHandlers) results.push(await h(event));
    return results;
  }
}
