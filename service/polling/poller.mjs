// Outbound-only polling (Termux on the owner's phone, behind NAT).
// The bot polls an authenticated queue (Supabase table or admin Worker
// endpoint) for notification events + admin commands, and posts
// heartbeat/status back. No inbound port is ever opened on the phone.
// Queue client interface:
//   poll() -> [{ id, type, payload }]        // commands + events, at-least-once
//   ack(id)
//   postHeartbeat(status)
//   putTransientQr({ qrPayload, expiresAt }) // admin-only, short expiry, never logged
// Command types: request_qr | config_sync | takeover | return_to_bot |
//                test_send | notification_event | logout |
//                pause_customer | resume_customer | unlink |
//                customer_message (server -> customer paid-order notice)
// Unknown command types are skipped safely (acked, never executed).
import { backoffDelayMs, MAX_RECONNECT_ATTEMPTS } from '../adapter/adapter.mjs';
import { loadConfig, normalizeAdminConfigOverrides } from '../config/config.mjs';
import { BotHttpClient } from '../http/bot-client.mjs';
import { newId } from '../util.mjs';

/** In-memory queue server simulation for tests/local runs. */
export class MockQueueClient {
  constructor() {
    this.pending = [];
    this.acked = [];
    this.heartbeats = [];
    this.transientQr = null;
    this.sendResults = [];
    this.events = [];
    this.offline = false;
  }
  enqueueCommand(type, payload = {}) {
    const item = { id: `cmd_${this.pending.length + this.acked.length + 1}`, type, payload };
    this.pending.push(item);
    return item;
  }
  async poll() {
    if (this.offline) throw new Error('offline (mô phỏng)');
    return structuredClone(this.pending);
  }
  async ack(id) {
    if (this.offline) throw new Error('offline (mô phỏng)');
    this.pending = this.pending.filter((i) => i.id !== id);
    this.acked.push(id);
  }
  async postHeartbeat(status) {
    if (this.offline) throw new Error('offline (mô phỏng)');
    this.heartbeats.push(structuredClone(status));
  }
  async putTransientQr({ qrPayload, expiresAt }) {
    if (this.offline) throw new Error('offline (mô phỏng)');
    this.transientQr = { qrPayload, expiresAt };
  }
  async sendResult(result) {
    if (this.offline) throw new Error('offline (mô phỏng)');
    this.sendResults.push(structuredClone(result));
  }
  async postEvent(event) {
    if (this.offline) throw new Error('offline (mô phỏng)');
    this.events.push(structuredClone(event));
  }
}

/**
 * HTTP queue client for the admin Worker (docs/ADMIN.md):
 * POST {BOT_ADMIN_URL}/api/bot/{poll|ack|heartbeat|qr|send-result|event}
 * with Authorization: Bearer <ZALO_BOT_TOKEN>. Responses use the
 * { ok, data } / { ok:false, error } envelope.
 */
export class HttpQueueClient {
  constructor({ baseUrl, token, client, fetchImpl, timeoutMs, now, nonceFn } = {}) {
    this.client = client ?? new BotHttpClient({
      baseUrl, token, fetchImpl, timeoutMs, now, nonceFn, signed: false,
    });
  }
  async poll(limit) {
    const data = await this.client.post('poll', limit ? { limit } : {});
    return Array.isArray(data) ? data : (data?.items ?? []);
  }
  ack(id) { return this.client.post('ack', { id }); }
  postHeartbeat(status) { return this.client.post('heartbeat', { status }); }
  putTransientQr({ qrPayload, expiresAt }) {
    return this.client.post('qr', { qrPayload, expiresAt });
  }
  sendResult({ notificationId, ok, error }) {
    return this.client.post('send-result',
      { notificationId, ok: Boolean(ok), ...(error ? { error: String(error).slice(0, 300) } : {}) });
  }
  postEvent({ eventId, type, payload }) {
    return this.client.post('event', { eventId, type, payload });
  }
}

/**
 * Honest status for the admin UI: connection state, last heartbeat/event,
 * offline flag, queue depth. Admin must show last-seen, not assume 24/7.
 */
export class StatusReporter {
  constructor({ adapter, notifications, now = () => Date.now(), version = '0.1.0' }) {
    this.adapter = adapter; this.notifications = notifications;
    this.now = now; this.version = version;
    this.startedAt = now();
    this.lastEventAt = null;
    this.lastHeartbeatOkAt = null;
    this.lastPollOkAt = null;
    this.offline = false;
    this.lastError = null;
  }
  markEvent() { this.lastEventAt = new Date(this.now()).toISOString(); }
  snapshot() {
    return {
      version: this.version,
      connection: this.adapter?.state ?? 'disconnected',
      offline: this.offline,
      lastSeenAt: this.lastHeartbeatOkAt,
      lastPollOkAt: this.lastPollOkAt,
      lastEventAt: this.lastEventAt,
      queuedNotifications: this.notifications?.pendingCount() ?? 0,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      uptimeMs: this.now() - this.startedAt,
      at: new Date(this.now()).toISOString(),
    };
  }
}

export class Poller {
  constructor({ store, queueClient, adapter, engine, notifications, status, logger,
    now = () => Date.now(), qrTtlMs = 2 * 60 * 1000, management = null, onConfigSync = null }) {
    Object.assign(this, { store, queueClient, adapter, engine, notifications, status, logger, now, qrTtlMs, management, onConfigSync });
    this.failures = 0;
    this.polling = false; // overlap guard: interval ticks must not double-run commands
    this.heartbeating = false;
    this.lastPruneAt = 0;
  }

  nextDelayMs() {
    return this.failures === 0 ? 0 : backoffDelayMs(Math.min(this.failures, MAX_RECONNECT_ATTEMPTS));
  }

  async heartbeat() {
    if (this.heartbeating) return false;
    this.heartbeating = true;
    try {
      await this.queueClient.postHeartbeat(this.status.snapshot());
      this.status.lastHeartbeatOkAt = new Date(this.now()).toISOString();
      this.status.offline = false;
      return true;
    } catch {
      this.status.offline = true; // honest offline state; queue keeps working locally
      return false;
    } finally {
      this.heartbeating = false;
    }
  }

  /** Report a bot-side event to the admin Worker (dedupe by eventId). */
  async reportEvent(type, payload = {}) {
    if (typeof this.queueClient.postEvent !== 'function') return false;
    try {
      await this.queueClient.postEvent({ eventId: newId('evt'), type, payload });
      return true;
    } catch (err) {
      this.logger?.warn('Báo sự kiện lên admin thất bại',
        { type, error: String(err?.code ?? 'UNAVAILABLE') });
      return false;
    }
  }

  /** One poll cycle. Safe across offline gaps/restarts: processed command IDs
   *  persist in the store, so redelivery never repeats side-effects. */
  async pollOnce() {
    if (this.polling) return { ok: false, handled: 0, skipped: true };
    this.polling = true;
    try {
      return await this.#pollOnceInner();
    } finally {
      this.polling = false;
    }
  }

  async #pollOnceInner() {
    // Bounded local growth on the phone: dedupe records older than 30 days
    // can no longer be redelivered by the queue (attempts/expiry bounded).
    if (this.now() - this.lastPruneAt > 60 * 60 * 1000) {
      this.lastPruneAt = this.now();
      try { this.store.pruneOld?.(this.now() - 30 * 24 * 3600 * 1000); } catch { /* prune is housekeeping */ }
    }
    let items;
    try {
      items = await this.queueClient.poll();
      this.failures = 0;
      this.status.lastPollOkAt = new Date(this.now()).toISOString();
      this.status.offline = false;
    } catch {
      this.failures += 1;
      this.status.offline = true;
      this.logger?.warn('Không poll được hàng đợi (mất mạng?), sẽ thử lại', { failures: this.failures });
      return { ok: false, handled: 0 };
    }
    let handled = 0;
    for (const item of items) {
      if (this.store.get('processedCommands', item.id)) {
        await this.queueClient.ack(item.id).catch(() => {});
        continue; // duplicate delivery after offline gap: ack, never re-run
      }
      try {
        await this.handleCommand(item);
        this.store.put('processedCommands', item.id, { at: new Date(this.now()).toISOString(), type: item.type });
        handled += 1;
      } catch (err) {
        this.logger?.warn('Xử lý lệnh admin thất bại',
          { type: item.type, error: String(err?.code ?? err?.name ?? 'unknown').slice(0, 80) });
        continue; // leave unacked for bounded redelivery by the server
      }
      await this.queueClient.ack(item.id).catch(() => {});
    }
    return { ok: true, handled };
  }

  async handleCommand({ type, payload = {} }) {
    switch (type) {
      case 'request_qr': {
        // QR payload goes ONLY to the authenticated admin channel, short-lived,
        // never logged, never sent to customers. The adapter surfaces each
        // generated QR through onQr (fresh QRs after expiry included).
        const putQr = async ({ qrPayload }) => {
          await this.queueClient.putTransientQr({
            qrPayload, expiresAt: new Date(this.now() + this.qrTtlMs).toISOString(),
          });
        };
        const result = await this.adapter.startQrLogin({ onQr: putQr });
        if (result?.qrPayload && !result.qrDelivered) await putQr(result);
        this.logger?.info('Đã tạo QR đăng nhập cho admin (nội dung QR không ghi log)');
        break;
      }
      case 'config_sync': {
        const overrides = normalizeAdminConfigOverrides(payload.config ?? {});
        const next = loadConfig(overrides); // validated; secrets/code rejected
        // Keep the management guide in step with an admin-synced core guide.
        // A null admin guide means "not configured in admin" and must not
        // wipe the bot's approved built-in guide.
        if (overrides.guide && typeof overrides.guide === 'object') {
          for (const device of ['iphone', 'android']) {
            if (overrides.guide[device]) next.managementGuide[device] = overrides.guide[device];
          }
        }
        this.engine.config = next;
        if (this.notifications) this.notifications.config = next;
        if (this.management) this.management.config = next;
        this.onConfigSync?.(next);
        // Persist the normalized overrides so a restart reloads the synced
        // config instead of falling back to defaults until the next save.
        this.store.put('configOverrides', 'current', overrides);
        this.logger?.info('Đã đồng bộ cấu hình bot từ admin');
        break;
      }
      case 'takeover': {
        if (!payload.zaloUserId) break;
        this.store.put('takeovers', payload.zaloUserId,
          { active: true, at: new Date(this.now()).toISOString(), by: payload.by ?? 'admin' });
        break;
      }
      case 'return_to_bot': {
        if (!payload.zaloUserId) break;
        this.store.put('takeovers', payload.zaloUserId,
          { active: false, at: new Date(this.now()).toISOString(), by: payload.by ?? 'admin' });
        break;
      }
      case 'test_send': {
        const to = payload.zaloUserId || this.engine.config.notificationRecipientId;
        if (to) await this.adapter.sendText(to, 'Tin nhắn kiểm tra từ Locket Studio bot.');
        break;
      }
      case 'notification_event': {
        // Website/admin event delivered via queue (server-side enqueue).
        const item = this.notifications?.enqueue(payload.eventType, payload.payload ?? {});
        if (payload.notificationId && typeof this.queueClient.sendResult === 'function') {
          await this.notifications?.flush().catch(() => {});
          const sent = item?.status === 'sent';
          await this.queueClient.sendResult({
            notificationId: payload.notificationId, ok: sent,
            ...(sent ? {} : { error: item ? 'Chưa gửi được thông báo cho chủ' : 'Thông báo đang tắt hoặc chưa có người nhận' }),
          }).catch(() => {});
        }
        break;
      }
      case 'logout': {
        // Adapter logout wipes the saved Zalo session; status then honestly
        // reports needs-relogin until the owner rescans QR. Links, orders
        // and config are kept. In-flight management sessions are dropped.
        if (typeof this.adapter.logout === 'function') await this.adapter.logout();
        else await this.adapter.disconnect?.();
        this.management?.clearAllSessions?.();
        this.store.put('meta', 'botSession',
          { state: 'needs-relogin', at: new Date(this.now()).toISOString() });
        this.logger?.info('Đã đăng xuất Zalo theo lệnh admin; trạng thái: cần đăng nhập lại');
        break;
      }
      case 'pause_customer': {
        if (payload.zaloUserId) {
          this.store.put('pausedCustomers', payload.zaloUserId,
            { paused: true, at: new Date(this.now()).toISOString(), by: payload.by ?? 'admin' });
          this.management?.clearSession?.(payload.zaloUserId);
        }
        break;
      }
      case 'resume_customer': {
        if (payload.zaloUserId) {
          this.store.put('pausedCustomers', payload.zaloUserId,
            { paused: false, at: new Date(this.now()).toISOString(), by: payload.by ?? 'admin' });
        }
        break;
      }
      case 'customer_message': {
        // Paid-order notice from the server (payment confirmed /
        // activated / rejected / review). Engine builds the plain text
        // and fetches delivery secrets via the backend channel.
        const texts = await this.engine.handleCustomerMessage(payload);
        for (const text of texts) await this.adapter.sendText(payload.zaloUserId, text);
        break;
      }
      case 'unlink': {
        // Admin removed the server-side zalo_links row; drop the bot-local
        // link too so the username stops appearing in the customer's menu.
        // (Admin must enqueue this command; deleting the DB row alone
        // leaves the local link behind.)
        if (payload.zaloUserId && payload.username) {
          this.store.delete('links', `${payload.zaloUserId}:${payload.username}`);
          this.management?.clearSession?.(payload.zaloUserId);
        }
        break;
      }
      default:
        this.logger?.warn('Lệnh admin không nhận diện được, bỏ qua', { type });
    }
  }
}
