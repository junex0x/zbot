// Locket backend client interface + mock.
// The bot NEVER calls the provider (caidat) directly and never decides
// sensitive issuance itself: it asks the Locket Studio backend, which owns
// shop_orders / partner_trials / portal_accounts and the provider key.
// Interface (all async):
//   getTrialOffer() -> { packageCode, name, price, benefits[], conditions[],
//                        approval: 'auto'|'manual', requiresPayment: boolean }
//   checkUsername({username, zaloUserId}) ->
//     { formatValid, exists, eligible, ownedByOther, hasPendingOrder, reason? }
//   createTrialOrder({idempotencyKey, zaloUserId, username, packageCode, source:'zalo'}) ->
//     order (see below); may throw {code:'TIMEOUT'|'AMBIGUOUS'} when outcome unknown
//   getOrderStatus({idempotencyKey, orderId, zaloUserId}) -> order | null
//   verifyAccessCode({username, code, zaloUserId}) -> { ok }
//   checkPermission({zaloUserId, username, action}) -> { allowed }
//   getAccount({username, zaloUserId}) -> { username, plan, status, expiresAt }
//   getPersonalizationOptions({username, group}) -> [{id,label}]
//   applyPersonalization({username, group, optionId, zaloUserId}) -> { ok }
// Order: { id, code, username, packageCode, price, status, createdAt, updatedAt,
//          expiresAt?, dnsUrl?, accessCode?, allowDns?, allowAccessCode?, attempts[] }
// status: pending|pending_approval|processing|review|completed|failed|cancelled|expired
// 'review' = "Cần kiểm tra" (ambiguous; never auto-retry issuance).
import { BotHttpClient, BotHttpError } from '../http/bot-client.mjs';

export class BackendError extends Error {
  constructor(code, message) { super(message ?? code); this.code = code; }
}

export class MockBackend {
  constructor(opts = {}) {
    this.offer = {
      packageCode: 'trial_24h', name: 'Locket Gold dùng thử 24 giờ', price: 0,
      benefits: ['Trải nghiệm Locket Gold trong 24 giờ, không cần chuyển khoản.'],
      conditions: ['Mỗi tên Locket áp dụng theo điều kiện của hệ thống. Hết hạn sẽ được báo sau khi kích hoạt.'],
      approval: 'auto', requiresPayment: false,
      ...(opts.offer ?? {}),
    };
    this.ownedUsernames = new Set(opts.ownedUsernames ?? []); // already managed elsewhere
    this.ineligible = new Set(opts.ineligible ?? []);
    this.accessCodes = new Map(Object.entries(opts.accessCodes ?? {})); // username -> code
    this.behavior = opts.behavior ?? 'complete'; // complete|processing|pending_approval|review|fail|timeout-complete|timeout-unknown|ambiguous
    this.pollsToComplete = opts.pollsToComplete ?? 0;
    this.ordersByKey = new Map();
    this.issuanceCount = 0; // real issuance side-effects (must stay 1 per order)
    this.createCalls = 0;
    this.statusCalls = 0;
    this.now = opts.now ?? (() => Date.now());
    this.paidBehavior = opts.paidBehavior ?? 'awaiting'; // awaiting|complete-on-claim
    this.paidOrdersByKey = new Map();
    this.paidCreateCalls = 0;
    this.checkoutUrl = opts.checkoutUrl ?? null; // SePay checkout link when configured
    this.dnsUrl = opts.dnsUrl ?? null;
    this.allowDns = opts.allowDns ?? false;
    this.allowAccessCode = opts.allowAccessCode ?? false;
    this.accessCodeToReturn = opts.accessCodeToReturn ?? null;
  }

  async getTrialOffer() { return structuredClone(this.offer); }

  async checkUsername({ username }) {
    const formatValid = /^[a-z0-9._]{3,30}$/.test(username);
    return {
      formatValid,
      exists: this.ownedUsernames.has(username),
      eligible: formatValid && !this.ineligible.has(username),
      ownedByOther: this.ownedUsernames.has(username),
      hasPendingOrder: [...this.ordersByKey.values()].some(
        (o) => o.username === username && ['pending', 'processing', 'pending_approval', 'review'].includes(o.status)),
      reason: this.ineligible.has(username) ? 'Tên Locket này chưa đủ điều kiện dùng thử.' : undefined,
    };
  }

  #makeOrder(input, status) {
    const t = new Date(this.now()).toISOString();
    return {
      id: `ord_${this.ordersByKey.size + 1}`, code: `ZB${String(this.ordersByKey.size + 1).padStart(6, '0')}`,
      username: input.username, packageCode: input.packageCode, price: this.offer.price,
      status, source: 'zalo', zaloUserId: input.zaloUserId,
      createdAt: t, updatedAt: t,
      expiresAt: status === 'completed' ? new Date(this.now() + 24 * 3600 * 1000).toISOString() : null,
      dnsUrl: this.allowDns ? this.dnsUrl : null,
      accessCode: this.allowAccessCode ? this.accessCodeToReturn : null,
      allowDns: this.allowDns, allowAccessCode: this.allowAccessCode,
      attempts: [{ at: t, action: 'create', result: status }],
      pollsLeft: this.pollsToComplete,
    };
  }

  async createTrialOrder(input) {
    this.createCalls += 1;
    const existing = this.ordersByKey.get(input.idempotencyKey);
    if (existing) return structuredClone(existing); // idempotent: no second issuance
    if (this.behavior === 'timeout-unknown') {
      throw new BackendError('TIMEOUT', 'Hết thời gian chờ, chưa rõ kết quả');
    }
    let status = 'completed';
    if (this.behavior === 'processing') status = 'processing';
    if (this.behavior === 'pending_approval' || this.offer.approval === 'manual') status = 'pending_approval';
    if (this.behavior === 'review' || this.behavior === 'ambiguous') status = 'review';
    if (this.behavior === 'fail') status = 'failed';
    const order = this.#makeOrder(input, status);
    this.ordersByKey.set(input.idempotencyKey, order);
    if (status !== 'failed') this.issuanceCount += 1;
    if (this.behavior === 'timeout-complete') {
      throw new BackendError('TIMEOUT', 'Hết thời gian chờ nhưng đơn đã tạo');
    }
    if (this.behavior === 'ambiguous') throw new BackendError('AMBIGUOUS', 'Kết quả chưa rõ');
    return structuredClone(order);
  }

  async getOrderStatus({ idempotencyKey, orderId }) {
    this.statusCalls += 1;
    const paid = (idempotencyKey && this.paidOrdersByKey.get(idempotencyKey))
      || [...this.paidOrdersByKey.values()].find((o) => o.code === orderId || o.id === orderId);
    if (paid) return structuredClone(paid);
    const order = this.ordersByKey.get(idempotencyKey);
    if (!order) return null;
    if (order.status === 'processing' && order.pollsLeft > 0) {
      order.pollsLeft -= 1;
      if (order.pollsLeft === 0) {
        order.status = 'completed';
        order.expiresAt = new Date(this.now() + 24 * 3600 * 1000).toISOString();
        order.updatedAt = new Date(this.now()).toISOString();
        order.attempts.push({ at: order.updatedAt, action: 'poll', result: 'completed' });
      }
    }
    return structuredClone(order);
  }

  async verifyAccessCode({ username, code }) {
    return { ok: this.accessCodes.get(username) === code && code !== '' };
  }

  async checkPermission({ username }) {
    return { allowed: !this.ownedUsernames.has(username) || this.accessCodes.has(username) };
  }

  async getAccount({ username }) {
    const order = [...this.ordersByKey.values()].find((o) => o.username === username && o.status === 'completed');
    return {
      username, plan: order ? 'trial' : null,
      status: order ? 'active' : 'unknown',
      expiresAt: order?.expiresAt ?? null,
    };
  }

  /** Paid order: creation never charges/activates. Dedupe mirrors the
   *  server: same key, or an open order for user+username+package. */
  async createPaidOrder(input) {
    this.paidCreateCalls += 1;
    const prices = { year: 30000, lifetime: 60000 };
    const names = { year: 'Locket Gold 1 năm', lifetime: 'Locket Gold vĩnh viễn' };
    const existing = this.paidOrdersByKey.get(input.idempotencyKey)
      ?? [...this.paidOrdersByKey.values()].find((o) => o.zaloUserId === input.zaloUserId
        && o.username === input.username && o.packageCode === input.packageKey
        && ['awaiting_payment', 'awaiting_confirmation', 'activating', 'review'].includes(o.status));
    if (existing) return { ...structuredClone(existing), created: false };
    if (this.ownedUsernames.has(input.username) && !this.accessCodes.has(input.username)) {
      throw new BackendError('FORBIDDEN', 'Tên Locket này đã có trên hệ thống. Bạn xác minh bằng mã truy cập web admin đã gửi trước, rồi mới mua hoặc gia hạn được.');
    }
    const t = new Date(this.now()).toISOString();
    const order = {
      id: `paid_${this.paidOrdersByKey.size + 1}`,
      code: `LS${String(this.paidOrdersByKey.size + 1).padStart(12, '0')}`,
      username: input.username, packageCode: input.packageKey,
      packageName: names[input.packageKey], price: prices[input.packageKey],
      status: 'awaiting_payment', claimed: false, source: 'zalo',
      zaloUserId: input.zaloUserId, createdAt: t, updatedAt: t,
      expiresAt: null, dnsUrl: null, accessCode: null,
      allowDns: false, allowAccessCode: false, attempts: [],
      payment: {
        amount: prices[input.packageKey],
        transferContent: null, checkoutUrl: this.checkoutUrl,
      },
    };
    order.payment.transferContent = order.code;
    this.paidOrdersByKey.set(input.idempotencyKey, order);
    return { ...structuredClone(order), created: true };
  }

  async markPaid({ zaloUserId, orderCode }) {
    const order = [...this.paidOrdersByKey.values()]
      .find((o) => o.code === orderCode && o.zaloUserId === zaloUserId);
    if (!order) throw new BackendError('NOT_FOUND', 'Không tìm thấy đơn này trong tài khoản của bạn.');
    if (order.status === 'awaiting_payment') {
      order.claimed = true;
      order.status = this.paidBehavior === 'complete-on-claim'
        ? 'paid_24h_pending_upgrade' : 'awaiting_confirmation';
      if (order.status === 'paid_24h_pending_upgrade') {
        order.expiresAt = new Date(this.now() + 24 * 3600000).toISOString();
      }
      order.updatedAt = new Date(this.now()).toISOString();
    }
    return structuredClone(order);
  }

  /** Test helper: simulate SePay/admin confirmation + activation. */
  confirmPaidOrder(orderCode) {
    const order = [...this.paidOrdersByKey.values()].find((o) => o.code === orderCode);
    if (!order) return null;
    order.claimed = true;
    // Confirmed payment auto-activates 24h; owner upgrades manually later.
    order.status = 'paid_24h_pending_upgrade';
    order.expiresAt = new Date(this.now() + 24 * 3600000).toISOString();
    order.updatedAt = new Date(this.now()).toISOString();
    return structuredClone(order);
  }

  async getOrders({ zaloUserId }) {
    return [...this.ordersByKey.values(), ...this.paidOrdersByKey.values()]
      .filter((o) => o.zaloUserId === zaloUserId)
      .map((o) => structuredClone(o));
  }

  async createSupport(input) {
    this.supportRequests = this.supportRequests ?? [];
    const record = { id: `sup_${this.supportRequests.length + 1}`, ...input };
    this.supportRequests.push(record);
    return { ok: true, id: record.id, supportId: record.id, status: 'open' };
  }
}

/**
 * HTTP backend client implementing the agreed contract
 * (docs/INTEGRATION.md): POST {BOT_BACKEND_URL}/api/bot/{action}, signed
 * with the scoped bot token. Actions: trial-offer, check-username,
 * create-trial-order, order-status, verify-access-code, check-permission,
 * account, management, orders, support-create.
 * create-trial-order is NEVER auto-retried here: timeout/network/5xx map to
 * BackendError AMBIGUOUS so the engine checks status and lands on
 * "Cần kiểm tra" instead of issuing twice.
 */
export class HttpBackendClient {
  constructor({ baseUrl, token, client, fetchImpl, timeoutMs, now, nonceFn } = {}) {
    this.client = client ?? new BotHttpClient({ baseUrl, token, fetchImpl, timeoutMs, now, nonceFn });
  }

  async #call(action, body, opts) {
    try {
      return await this.client.post(action, body, opts);
    } catch (err) {
      if (err instanceof BotHttpError) throw new BackendError(err.code, err.message);
      throw err;
    }
  }

  // Customer schemas are .strict(): send exactly the allowed fields so a
  // stray caller field can never turn a valid request into INVALID_INPUT.
  getTrialOffer() { return this.#call('trial-offer', {}); }
  checkUsername({ username, zaloUserId } = {}) {
    return this.#call('check-username', { username, zaloUserId });
  }
  createPaidOrder({ idempotencyKey, zaloUserId, username, packageKey, source } = {}) {
    return this.#call('create-paid-order',
      { idempotencyKey, zaloUserId, username, packageKey, source },
      { ambiguousOnFailure: true });
  }
  markPaid({ zaloUserId, orderCode } = {}) {
    return this.#call('mark-paid', { zaloUserId, orderCode });
  }
  createTrialOrder({ idempotencyKey, zaloUserId, username, packageCode, source } = {}) {
    return this.#call('create-trial-order',
      { idempotencyKey, zaloUserId, username, packageCode, source },
      { ambiguousOnFailure: true });
  }
  async getOrderStatus({ idempotencyKey, orderId, zaloUserId } = {}) {
    try {
      return await this.#call('order-status', {
        zaloUserId,
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(orderId ? { orderId } : {}),
      });
    } catch (err) {
      if (err.code === 'NOT_FOUND') return null;
      throw err;
    }
  }
  async verifyAccessCode({ username, code, zaloUserId } = {}) {
    try {
      const data = await this.#call('verify-access-code', { username, code, zaloUserId });
      return { ok: Boolean(data?.ok) };
    } catch (err) {
      if (['INVALID_CODE', 'FORBIDDEN', 'NOT_FOUND', 'INVALID_INPUT'].includes(err.code)) {
        return { ok: false };
      }
      throw err;
    }
  }
  async checkPermission({ zaloUserId, username, action } = {}) {
    try {
      const data = await this.#call('check-permission',
        { zaloUserId, username, ...(action ? { action } : {}) });
      return { allowed: Boolean(data?.allowed), expired: Boolean(data?.expired), reason: data?.reason };
    } catch (err) {
      if (err.code === 'FORBIDDEN') return { allowed: false, expired: false };
      throw err;
    }
  }
  getAccount({ zaloUserId, username } = {}) {
    return this.#call('account', { zaloUserId, username });
  }
  async getOrders({ zaloUserId } = {}) {
    const data = await this.#call('orders', { zaloUserId });
    return Array.isArray(data) ? data : (data?.orders ?? []);
  }
  /**
   * Customer support-create schema is strict
   * {zaloUserId, username?, orderCode?, message} with orderCode matching
   * /^LS[A-F0-9]{12}$/. Map the engine's {text, orderCode} shape onto it
   * and drop anything the schema would reject (null username, local order
   * ids) instead of failing the whole request as INVALID_INPUT.
   */
  createSupport({ zaloUserId, username, orderCode, text, message } = {}) {
    const body = {
      zaloUserId,
      message: String(message ?? text ?? '').trim().slice(0, 1000),
    };
    if (typeof username === 'string' && /^[a-z0-9._]{3,30}$/.test(username)) {
      body.username = username;
    }
    if (typeof orderCode === 'string' && /^LS[A-F0-9]{12}$/.test(orderCode)) {
      body.orderCode = orderCode;
    }
    return this.#call('support-create', body);
  }
  // No getPersonalizationOptions/applyPersonalization here: the customer
  // management allowlist has no such methods (UNSUPPORTED). In-bot
  // personalization goes through the management module only.
}
