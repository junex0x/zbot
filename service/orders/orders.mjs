// Bot-side order records (source=Zalo). The backend remains authoritative for
// issuance; these records make repeat messages / restarts / offline gaps safe.
import { createHash } from 'node:crypto';

export const ORDER_STATUS_LABELS = {
  pending: 'Chờ xử lý', pending_approval: 'Chờ duyệt', processing: 'Đang kích hoạt',
  awaiting_payment: 'Chờ chuyển khoản',
  awaiting_confirmation: 'Đang chờ admin xác nhận',
  activating: 'Đã xác nhận thanh toán, đang kích hoạt',
  review: 'Cần kiểm tra', completed: 'Đã kích hoạt',
  paid_24h_pending_upgrade: 'Đã kích hoạt Gold, admin đang hoàn tất nâng cấp', failed: 'Không thành công',
  cancelled: 'Đã hủy', expired: 'Đã hết hạn',
};
export const PAID_PACKAGE_NAMES = { year: 'Locket Gold 1 năm', lifetime: 'Locket Gold vĩnh viễn' };

export function idempotencyKeyFor({ zaloUserId, username, packageCode, clientRequestId }) {
  return createHash('sha256')
    .update(`zalo:${zaloUserId}:${username}:${packageCode}:${clientRequestId}`)
    .digest('hex');
}

export class OrderBook {
  constructor(store) { this.store = store; }
  byIdempotencyKey(key) {
    return this.store.all('orders').find((o) => o.idempotencyKey === key) ?? null;
  }
  byId(id) { return this.store.get('orders', id); }
  forUser(zaloUserId) {
    return this.store.all('orders')
      .filter((o) => o.zaloUserId === zaloUserId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  /** Create-or-return-existing: the core no-duplicate-order primitive. */
  claim(record) {
    const existing = this.byIdempotencyKey(record.idempotencyKey);
    if (existing) return { order: existing, created: false };
    this.store.put('orders', record.id, record);
    return { order: record, created: true };
  }
  update(order, patch) {
    const next = { ...order, ...patch, updatedAt: new Date().toISOString() };
    this.store.put('orders', order.id, next);
    return next;
  }
  hasPendingForUsername(username) {
    return this.store.all('orders').some(
      (o) => o.username === username
        && ['pending', 'pending_approval', 'processing', 'review',
          'awaiting_payment', 'awaiting_confirmation', 'activating'].includes(o.status));
  }
  byCode(code) {
    return this.store.all('orders').find((o) => o.code === code) ?? null;
  }
}
