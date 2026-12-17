// Owner notifications: queued, bounded retry, never blocks/fails orders.
// Recipient is config.notificationRecipientId (verified owner Zalo ID),
// independent from config.adminContactUrl shown to customers.
import { newId, formatVnd, formatTimeVN } from '../util.mjs';

export const NOTIFICATION_EVENTS = [
  'webOrder', 'zaloOrder', 'pending', 'verifiedPayment',
  'activationSuccess', 'activationFailure', 'supportRequest', 'disconnect',
];

const TITLES = {
  webOrder: 'Đơn mới từ website', zaloOrder: 'Đơn mới từ Zalo', pending: 'Đơn đang chờ xử lý',
  verifiedPayment: 'Thanh toán đã xác minh', activationSuccess: 'Kích hoạt thành công',
  activationFailure: 'Kích hoạt cần kiểm tra', supportRequest: 'Khách cần hỗ trợ',
  disconnect: 'Bot mất kết nối Zalo',
};

export class NotificationQueue {
  constructor({ store, config, adapter, logger, now = () => Date.now(), maxAttempts = 5 }) {
    this.store = store; this.config = config; this.adapter = adapter;
    this.logger = logger; this.now = now; this.maxAttempts = maxAttempts;
    this.flushing = false; // reentrancy guard: tick + chat flush must not double-send
  }

  /** Enqueue if enabled. Never throws into the caller's transaction. */
  enqueue(eventType, payload = {}) {
    try {
      if (!NOTIFICATION_EVENTS.includes(eventType)) {
        this.logger?.warn('Bỏ qua thông báo loại không nhận diện được', { eventType: String(eventType).slice(0, 40) });
        return null;
      }
      if (!this.config.toggles.notifications) return null;
      if (this.config.notificationEvents[eventType] === false) return null;
      if (!this.config.notificationRecipientId) return null;
      const item = {
        id: newId('ntf'), eventType,
        // Only safe fields; secrets are stripped by construction.
        payload: {
          orderCode: payload.orderCode ?? null, source: payload.source ?? null,
          username: payload.username ?? null, packageCode: payload.packageCode ?? null,
          amount: payload.amount ?? null, status: payload.status ?? null,
          supportId: payload.supportId ?? null,
        },
        status: 'queued', attempts: 0,
        createdAt: new Date(this.now()).toISOString(), updatedAt: new Date(this.now()).toISOString(),
      };
      this.store.put('notifications', item.id, item);
      return item;
    } catch (err) {
      this.logger?.warn('Không xếp được thông báo cho chủ', { eventType });
      return null;
    }
  }

  render(item) {
    const p = item.payload;
    const isOrder = !['supportRequest', 'disconnect'].includes(item.eventType);
    const lines = [isOrder ? 'ĐƠN LOCKET CẦN THEO DÕI' : (TITLES[item.eventType] ?? item.eventType), ''];
    if (isOrder) lines.push(TITLES[item.eventType] ?? item.eventType);
    if (p.orderCode) lines.push(`Mã đơn: ${p.orderCode}`);
    if (p.source) lines.push(`Nguồn: ${p.source}`);
    if (p.username) lines.push(`Username: ${p.username}`);
    if (p.packageCode) {
      const names = { trial_24h: 'Gold dùng thử 24 giờ', trial: 'Gold dùng thử 24 giờ',
        year: 'Locket Gold 1 năm', lifetime: 'Locket Gold vĩnh viễn' };
      lines.push(`Gói: ${names[p.packageCode] ?? p.packageCode}`);
    }
    if (p.amount !== null && p.amount !== undefined) lines.push(`Số tiền: ${formatVnd(p.amount)}`);
    if (p.status) {
      const labels = { awaiting_payment: 'Chờ chuyển khoản',
        awaiting_confirmation: 'Khách báo đã chuyển khoản, chờ xác nhận',
        paid: 'Đã xác nhận thanh toán', review: 'Cần kiểm tra',
        completed: 'Đã kích hoạt', pending: 'Đang chờ xử lý', open: 'Đang chờ hỗ trợ' };
      lines.push(`Trạng thái: ${labels[p.status] ?? p.status}`);
    }
    if (p.supportId) lines.push(`Mã hỗ trợ: ${p.supportId}`);
    lines.push(`Thời điểm: ${formatTimeVN(item.createdAt)}`);
    if (this.config.adminSiteUrl) lines.push('', 'Mở chi tiết trong admin:', this.config.adminSiteUrl);
    return lines.join('\n');
  }

  /** Attempt delivery of queued items. Failures stay queued until maxAttempts. */
  async flush() {
    if (this.flushing) return 0;
    this.flushing = true;
    try {
      return await this.#flushInner();
    } finally {
      this.flushing = false;
    }
  }

  async #flushInner() {
    let sent = 0;
    for (const item of this.store.all('notifications')) {
      if (item.status !== 'queued') continue;
      // Backoff between attempts so a disconnect does not burn all retries
      // within a few poll ticks.
      if (item.nextAttemptAt && Date.parse(item.nextAttemptAt) > this.now()) continue;
      try {
        await this.adapter.sendText(this.config.notificationRecipientId, this.render(item));
        item.status = 'sent'; item.attempts += 1; delete item.nextAttemptAt;
        item.updatedAt = new Date(this.now()).toISOString();
        this.store.put('notifications', item.id, item);
        sent += 1;
      } catch {
        item.attempts += 1;
        item.updatedAt = new Date(this.now()).toISOString();
        if (item.attempts >= this.maxAttempts) item.status = 'failed';
        else {
          const delayMs = Math.min(15 * 60 * 1000, 30 * 1000 * 2 ** (item.attempts - 1));
          item.nextAttemptAt = new Date(this.now() + delayMs).toISOString();
        }
        this.store.put('notifications', item.id, item);
        this.logger?.warn('Gửi thông báo cho chủ thất bại, sẽ thử lại', { id: item.id, attempts: item.attempts });
      }
    }
    return sent;
  }

  pendingCount() {
    return this.store.all('notifications').filter((n) => n.status === 'queued').length;
  }
}
