// Deterministic conversation engine. No AI decides sensitive API calls:
// every issuance goes through the backend client after an explicit
// confirmation screen, with an idempotency key claimed before any await.
import { normalizeText, formatVnd, formatTimeVN, newId, sleep } from '../util.mjs';
import { OrderBook, ORDER_STATUS_LABELS, idempotencyKeyFor } from '../orders/orders.mjs';

const USERNAME_RE = /^[a-z0-9._]{3,30}$/;
const PRICE_KEYWORDS = /(^|\s)(bang gia|gia|bao nhieu|mua gold|goi nam|vinh vien)(\s|$)/;

export class ConversationEngine {
  constructor({ store, config, backend, notifications, logger, now = () => Date.now(),
    sleepFn = sleep, pollAttempts = 3, pollDelayMs = 2000, management = null }) {
    this.store = store; this.config = config; this.backend = backend;
    this.management = management; // ManagementHandler, wired by createBot
    this.syncManagementOwners = null; // optional mock-backend link sync
    this.notifications = notifications; this.logger = logger;
    this.now = now; this.sleepFn = sleepFn;
    this.pollAttempts = pollAttempts; this.pollDelayMs = pollDelayMs;
    this.orders = new OrderBook(store);
  }

  // ---------- state helpers ----------
  conv(userId) { return this.store.get('conversations', userId); }
  setStep(userId, step, data = {}, prompt = '') {
    const prev = this.conv(userId) ?? {};
    const next = {
      zaloUserId: userId, step, data,
      managedUsername: data.username ?? prev.managedUsername ?? null,
      stepToken: (prev.stepToken ?? 0) + 1,
      expiresAt: this.now() + this.config.sessionTtlMs,
      updatedAt: new Date(this.now()).toISOString(), lastPrompt: prompt,
    };
    this.store.put('conversations', userId, next);
    return next;
  }
  linksFor(userId) { return this.store.all('links').filter((l) => l.zaloUserId === userId); }
  linkOwner(username) { return this.store.all('links').find((l) => l.username === username) ?? null; }
  knownUsername(userId) {
    return this.conv(userId)?.managedUsername ?? this.linksFor(userId)[0]?.username ?? null;
  }
  audit(action, userId, username) {
    const id = newId('aud');
    this.store.put('audit', id, { id, action, zaloUserId: userId, username: username ?? null, at: new Date(this.now()).toISOString() });
  }

  // ---------- texts ----------
  menuText(userId) {
    const known = this.knownUsername(userId);
    const lines = [this.config.greeting];
    if (known) lines.push(`Username đang quản lý: ${known}`);
    lines.push(this.config.menuIntro,
      '1. Kích hoạt Locket 24 giờ',
      '2. Bảng giá / Mua Gold',
      '3. Quản lý Locket của tôi',
      '4. Đơn hàng của tôi',
      '5. Hướng dẫn cài Gold',
      '6. Liên hệ hỗ trợ',
      'Gõ "menu" để về menu, "quay lại" để lùi một bước, "hủy" để hủy thao tác, "hỗ trợ" để gặp hỗ trợ.');
    return lines.join('\n');
  }
  showMenu(userId, prefix) {
    const text = this.menuText(userId);
    this.setStep(userId, 'menu', {}, text);
    return prefix ? [prefix, text] : [text];
  }
  /** Menu item 3: management handler when a username is linked; the core
   * link-by-access-code flow when nothing is linked yet. */
  async startManagement(userId) {
    if (this.management && this.linksFor(userId).length) {
      this.syncManagementOwners?.(userId);
      return this.management.start(userId);
    }
    return this.showManage(userId);
  }
  priceText() {
    return [
      'Bảng giá Locket Gold:',
      `1. Gói ${this.config.packageNames.year}: ${formatVnd(this.config.prices.year)}`,
      `2. Gói ${this.config.packageNames.lifetime}: ${formatVnd(this.config.prices.lifetime)}`,
      '3. Kích hoạt dùng thử 24 giờ',
      '0. Về menu',
      'Bạn chọn gói nào? Nhấn số tương ứng nhé.',
    ].join('\n');
  }
  contactText(userId, packageKey) {
    const username = this.knownUsername(userId) ?? '{username}';
    const template = `Chào admin, mình muốn mua Locket Gold ${this.config.packageNames[packageKey]} cho username ${username}.`;
    return [
      `Gói ${this.config.packageNames[packageKey]} có giá ${formatVnd(this.config.prices[packageKey])}.`,
      'Gói này được admin hỗ trợ trực tiếp, bot không thu tiền và không tự kích hoạt gói trả phí.',
      `Liên hệ admin tại: ${this.config.adminContactUrl}`,
      'Bạn sao chép nội dung này gửi cho admin nhé:',
      template,
    ].join('\n');
  }

  // ---------- entry ----------
  async handle(event) {
    const { eventId, zaloUserId, text } = event;
    if (event.isOwn || event.isGroup) return []; // private messages only, ignore own
    if (eventId && !this.store.putIfAbsent('processedEvents', eventId, { at: new Date(this.now()).toISOString() })) {
      return []; // duplicate event: never act twice
    }
    // Per-customer pause (admin pause_customer): bot stays silent for this
    // user until resume_customer; the message is not acted on later.
    if (this.store.get('pausedCustomers', zaloUserId)?.paused) return [];
    const takeover = this.store.get('takeovers', zaloUserId);
    if (takeover?.active) return []; // admin is handling this conversation
    if (!this.config.toggles.autoReply) return [];
    const norm = normalizeText(text);
    if (this.config.toggles.maintenanceMode && norm !== 'ho tro') {
      return [this.config.maintenanceMessage];
    }
    if (norm === 'duyet') return this.showMenu(zaloUserId, 'Lệnh này không có tác dụng trong bot. Bạn chọn mục bên dưới nhé.');
    if (norm === 'ho tro') {
      this.management?.clearSession?.(zaloUserId);
      return this.startSupport(zaloUserId, {});
    }
    // Management module first: an active management session consumes the
    // event; null falls through to the core engine (including "menu",
    // which the handler clears its session for and returns null).
    if (this.management) {
      this.syncManagementOwners?.(zaloUserId);
      const managed = await this.management.handle(event);
      if (managed !== null) return managed;
    }

    const conv = this.conv(zaloUserId);
    // Stale-step answers never confirm new transactions.
    if (event.stepToken !== undefined && conv && event.stepToken !== conv.stepToken) {
      return ['Thao tác này đã cũ nên mình không thực hiện. Bạn xem bước hiện tại bên dưới nhé.', conv.lastPrompt || this.menuText(zaloUserId)];
    }
    // Operation-session expiry is separate from order state: orders persist,
    // but an expired confirmation screen can no longer confirm anything.
    if (conv && conv.step !== 'menu' && this.now() > conv.expiresAt) {
      return this.showMenu(zaloUserId, 'Phiên thao tác đã hết hạn nên mình chưa thực hiện yêu cầu vừa rồi. Đơn hàng đã tạo (nếu có) vẫn được giữ nguyên.');
    }

    if (['menu', 'bat dau', 'start'].includes(norm)) return this.showMenu(zaloUserId);
    if (norm === 'huy') {
      return this.showMenu(zaloUserId, 'Đã hủy thao tác hiện tại. Lưu ý: hủy không hoàn tác đơn đã hoàn tất.');
    }
    if (norm === 'quay lai') return this.goBack(zaloUserId);

    const step = conv?.step ?? 'menu';
    if (PRICE_KEYWORDS.test(norm) && ['menu', 'price'].includes(step)) {
      const t = this.priceText();
      this.setStep(zaloUserId, 'price', {}, t);
      return [t];
    }

    switch (step) {
      case 'menu': return this.onMenu(zaloUserId, norm, text);
      case 'price': return this.onPrice(zaloUserId, norm);
      case 'activation_choose': return this.onActivationChoose(zaloUserId, norm, conv);
      case 'activation_username': return this.onActivationUsername(zaloUserId, text, conv);
      case 'activation_owned': return this.onActivationOwned(zaloUserId, norm, conv);
      case 'activation_confirm': return this.onActivationConfirm(zaloUserId, norm, conv);
      case 'post_activation': return this.onPostActivation(zaloUserId, norm, conv);
      case 'guide_device': return this.onGuideDevice(zaloUserId, norm, conv);
      case 'guide': return this.onGuide(zaloUserId, norm, conv);
      case 'guide_error': return this.onGuideError(zaloUserId, text, conv);
      case 'manage': return this.onManage(zaloUserId, norm, conv);
      case 'manage_detail': return this.onManageDetail(zaloUserId, norm, conv);
      case 'link_username': return this.onLinkUsername(zaloUserId, text, conv);
      case 'link_code': return this.onLinkCode(zaloUserId, text, conv);
      case 'unlink_confirm': return this.onUnlinkConfirm(zaloUserId, norm, conv);
      case 'unlink_code': return this.onUnlinkCode(zaloUserId, text, conv);
      case 'personalize_choice': return this.onPersonalizeChoice(zaloUserId, norm, conv);
      case 'personalize_group': return this.onPersonalizeGroup(zaloUserId, norm, conv);
      case 'personalize_option': return this.onPersonalizeOption(zaloUserId, norm, conv);
      case 'orders': return this.onOrders(zaloUserId, norm, conv);
      case 'order_detail': return this.onOrderDetail(zaloUserId, norm, conv);
      case 'support_text': return this.onSupportText(zaloUserId, text, conv);
      default: return this.showMenu(zaloUserId);
    }
  }

  invalid(userId, conv) {
    return ['Mình chưa hiểu lựa chọn này. Bạn nhấn số trong danh sách, hoặc gõ "menu" / "quay lại" / "hủy" nhé.',
      conv?.lastPrompt || this.menuText(userId)];
  }
  goBack(userId) {
    const step = this.conv(userId)?.step;
    if (['activation_confirm', 'activation_owned'].includes(step)) return this.startActivation(userId);
    if (['guide', 'guide_device', 'guide_error', 'personalize_choice', 'personalize_group', 'personalize_option', 'unlink_confirm'].includes(step)) {
      const username = this.knownUsername(userId);
      if (username) return this.showManageDetail(userId, username);
    }
    if (step === 'order_detail') return this.showOrders(userId);
    return this.showMenu(userId);
  }

  // ---------- menu / price ----------
  async onMenu(userId, norm) {
    switch (norm) {
      case '1': return this.startActivation(userId);
      case '2': { const t = this.priceText(); this.setStep(userId, 'price', {}, t); return [t]; }
      case '3': return this.startManagement(userId);
      case '4': return this.showOrders(userId);
      case '5': return this.startGuide(userId, this.knownUsername(userId));
      case '6': return this.startSupport(userId, {});
      default: return this.invalid(userId, this.conv(userId));
    }
  }
  async onPrice(userId, norm) {
    if (norm === '1' || norm === '2') {
      // Paid choices NEVER create orders / charge / activate.
      const key = norm === '1' ? 'year' : 'lifetime';
      const t = this.contactText(userId, key);
      this.setStep(userId, 'price', {}, this.priceText());
      return [t, this.priceText()];
    }
    if (norm === '3') return this.startActivation(userId);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, this.conv(userId));
  }

  // ---------- activation ----------
  async startActivation(userId) {
    if (!this.config.toggles.trialIntake) {
      return this.showMenu(userId, 'Hiện bot tạm ngưng nhận kích hoạt 24 giờ. Bạn liên hệ hỗ trợ giúp mình nhé.');
    }
    const offer = await this.backend.getTrialOffer();
    if (offer.price > 0 || offer.requiresPayment) {
      return this.showMenu(userId, `Gói này cần thanh toán nên bot không tự thu tiền. Bạn liên hệ admin tại ${this.config.adminContactUrl} nhé.`);
    }
    const intro = [
      `${offer.name} — ${offer.price === 0 ? 'miễn phí' : formatVnd(offer.price)}`,
      'Quyền lợi:', ...offer.benefits.map((b) => `- ${b}`),
      'Điều kiện:', ...offer.conditions.map((c) => `- ${c}`),
    ];
    const linked = this.linksFor(userId);
    if (linked.length) {
      const lines = [...intro, 'Bạn muốn kích hoạt cho username nào?'];
      linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
      lines.push(`${linked.length + 1}. Nhập username khác`, '0. Về menu');
      const t = lines.join('\n');
      this.setStep(userId, 'activation_choose', { offer }, t);
      return [t];
    }
    const t = [...intro, 'Bạn gửi username Locket muốn kích hoạt nhé (ví dụ: ten.cua.ban).'].join('\n');
    this.setStep(userId, 'activation_username', { offer }, t);
    return [t];
  }
  async onActivationChoose(userId, norm, conv) {
    const linked = this.linksFor(userId);
    const n = Number(norm);
    if (norm === '0') return this.showMenu(userId);
    if (Number.isInteger(n) && n >= 1 && n <= linked.length) {
      return this.prepareConfirmation(userId, linked[n - 1].username, conv.data.offer);
    }
    if (n === linked.length + 1) {
      const t = 'Bạn gửi username Locket muốn kích hoạt nhé.';
      this.setStep(userId, 'activation_username', { offer: conv.data.offer }, t);
      return [t];
    }
    return this.invalid(userId, conv);
  }
  async onActivationUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      return ['Username chưa đúng định dạng (3–30 ký tự: chữ thường, số, dấu chấm hoặc gạch dưới). Bạn kiểm tra và gửi lại nhé.', conv.lastPrompt];
    }
    return this.prepareConfirmation(userId, username, conv.data.offer);
  }
  async prepareConfirmation(userId, username, offer) {
    const check = await this.backend.checkUsername({ username, zaloUserId: userId });
    if (!check.formatValid) return this.showMenu(userId, 'Username chưa đúng định dạng. Bạn kiểm tra lại nhé.');
    const owner = this.linkOwner(username);
    if ((check.ownedByOther || (owner && owner.zaloUserId !== userId)) && (!owner || owner.zaloUserId !== userId)) {
      const t = [
        `Username ${username} đã có trên hệ thống nên mình không thể tự nhận quyền quản lý chỉ bằng cách nhập username.`,
        '1. Xác minh bằng mã truy cập để liên kết',
        '2. Liên hệ hỗ trợ',
        '0. Về menu',
      ].join('\n');
      this.setStep(userId, 'activation_owned', { username, offer }, t);
      return [t];
    }
    if (check.hasPendingOrder || this.orders.hasPendingForUsername(username)) {
      return this.showMenu(userId, `Username ${username} đang có đơn chờ xử lý nên mình không tạo thêm đơn mới. Bạn vào mục 4 "Đơn hàng của tôi" để kiểm tra trạng thái nhé.`);
    }
    if (!check.eligible) {
      return this.showMenu(userId, check.reason ?? `Username ${username} chưa đủ điều kiện kích hoạt dùng thử.`);
    }
    const t = [
      'Bạn xác nhận thông tin kích hoạt nhé:',
      `Username: ${username}`,
      `Gói: ${offer.name}`,
      `Giá: ${offer.price === 0 ? 'Miễn phí' : formatVnd(offer.price)}`,
      offer.approval === 'manual' ? 'Đơn sẽ chờ admin duyệt sau khi gửi.' : 'Đơn được hệ thống xử lý tự động sau khi bạn xác nhận.',
      '1. Xác nhận kích hoạt',
      '2. Quay lại',
      '0. Hủy',
    ].join('\n');
    this.setStep(userId, 'activation_confirm',
      { username, offer, clientRequestId: newId('req') }, t);
    return [t];
  }
  async onActivationOwned(userId, norm, conv) {
    if (norm === '1') {
      const t = `Bạn gửi mã truy cập của username ${conv.data.username} để xác minh nhé. Mã chỉ dùng để kiểm tra, mình không lưu lại mã.`;
      this.setStep(userId, 'link_code', { username: conv.data.username }, t);
      return [t];
    }
    if (norm === '2') return this.startSupport(userId, { username: conv.data.username });
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  async onActivationConfirm(userId, norm, conv) {
    if (norm === '2') return this.startActivation(userId);
    if (norm === '0') return this.showMenu(userId, 'Đã hủy thao tác hiện tại. Lưu ý: hủy không hoàn tác đơn đã hoàn tất.');
    if (norm !== '1' && norm !== 'xac nhan') return this.invalid(userId, conv);
    const { username, offer, clientRequestId } = conv.data;
    const idempotencyKey = idempotencyKeyFor({
      zaloUserId: userId, username, packageCode: offer.packageCode, clientRequestId,
    });
    // Claim locally BEFORE any await: parallel/repeat confirms see the same order.
    const { order, created } = this.orders.claim({
      id: newId('ord'), code: null, idempotencyKey, clientRequestId,
      source: 'zalo', zaloUserId: userId, username,
      packageCode: offer.packageCode, price: offer.price, status: 'pending',
      backendOrderId: null, expiresAt: null, attempts: [],
      createdAt: new Date(this.now()).toISOString(), updatedAt: new Date(this.now()).toISOString(),
    });
    if (!created) return this.reportOrder(userId, order, 'Đơn này đã được ghi nhận trước đó, mình không tạo thêm đơn mới.');
    this.audit('trial.order.created', userId, username);
    this.notifications?.enqueue('zaloOrder', { source: 'Zalo', username, packageCode: offer.packageCode, amount: offer.price, status: 'pending' });
    this.notifications?.enqueue('pending', { source: 'Zalo', username, packageCode: offer.packageCode, amount: offer.price, status: 'pending' });

    let backendOrder = null;
    try {
      backendOrder = await this.backend.createTrialOrder({
        idempotencyKey, zaloUserId: userId, username, packageCode: offer.packageCode, source: 'zalo',
      });
    } catch (err) {
      if (err.code === 'TIMEOUT' || err.code === 'AMBIGUOUS') {
        // Timeout: check authoritative status BEFORE any retry.
        backendOrder = await this.backend.getOrderStatus({ idempotencyKey, zaloUserId: userId }).catch(() => null);
        if (!backendOrder && err.code === 'TIMEOUT') {
          try {
            backendOrder = await this.backend.createTrialOrder({
              idempotencyKey, zaloUserId: userId, username, packageCode: offer.packageCode, source: 'zalo',
            });
          } catch { backendOrder = null; }
        }
        if (!backendOrder) {
          const review = this.orders.update(order, {
            status: 'review',
            attempts: [...order.attempts, { at: new Date(this.now()).toISOString(), action: 'create', result: 'review' }],
          });
          this.notifications?.enqueue('activationFailure', { source: 'Zalo', username, packageCode: offer.packageCode, status: 'review' });
          return this.reportOrder(userId, review);
        }
      } else {
        const failed = this.orders.update(order, { status: 'failed' });
        this.notifications?.enqueue('activationFailure', { source: 'Zalo', username, packageCode: offer.packageCode, status: 'failed' });
        return this.reportOrder(userId, failed);
      }
    }
    // Poll while processing (bounded).
    for (let i = 0; backendOrder.status === 'processing' && i < this.pollAttempts; i += 1) {
      await this.sleepFn(this.pollDelayMs);
      const next = await this.backend.getOrderStatus({ idempotencyKey, zaloUserId: userId }).catch(() => null);
      if (next) backendOrder = next;
    }
    const saved = this.saveBackendOrder(order, backendOrder);
    return this.reportOrder(userId, saved, null, backendOrder);
  }
  saveBackendOrder(local, backendOrder) {
    return this.orders.update(local, {
      code: backendOrder.code ?? local.code,
      backendOrderId: backendOrder.id ?? local.backendOrderId,
      status: backendOrder.status,
      expiresAt: backendOrder.expiresAt ?? null,
      attempts: backendOrder.attempts ?? local.attempts,
    });
  }
  linkUsername(userId, username, method) {
    const t = new Date(this.now()).toISOString();
    this.store.put('links', `${userId}:${username}`,
      { zaloUserId: userId, username, method, verifiedAt: t, lastVerifiedAt: t });
    this.audit('link.created', userId, username);
  }
  /** Report an order honestly; success only on authoritative completed+expiry. */
  reportOrder(userId, order, prefix = null, backendOrder = null) {
    const lines = [];
    if (prefix) lines.push(prefix);
    if (order.status === 'completed') {
      if (!order.expiresAt || Date.parse(order.expiresAt) <= this.now()) {
        const review = this.orders.update(order, { status: 'review' });
        return this.reportOrder(userId, review, prefix);
      }
      this.linkUsername(userId, order.username, 'trial-order');
      this.notifications?.enqueue('activationSuccess', {
        orderCode: order.code, source: 'Zalo', username: order.username,
        packageCode: order.packageCode, amount: order.price, status: 'completed',
      });
      lines.push(
        'Kích hoạt thành công!',
        `Username: ${order.username}`,
        `Mã đơn: ${order.code ?? order.id}`,
        `Hạn dùng thử đến: ${formatTimeVN(order.expiresAt)}`,
      );
      if (backendOrder?.allowDns && backendOrder.dnsUrl) lines.push(`Link DNS của bạn: ${backendOrder.dnsUrl}`);
      if (backendOrder?.allowAccessCode && backendOrder.accessCode) lines.push(`Mã truy cập của bạn: ${backendOrder.accessCode}`);
      lines.push(
        'Bạn muốn làm gì tiếp theo?',
        '1. Xem hướng dẫn cài Gold',
        '2. Cá nhân hóa trên website',
        '3. Cá nhân hóa ngay trong bot',
        '4. Liên hệ hỗ trợ',
        '0. Về menu');
      const t = lines.join('\n');
      this.setStep(userId, 'post_activation', { username: order.username, orderId: order.id }, t);
      return [t];
    }
    if (order.status === 'review') {
      lines.push(
        `Đơn cho username ${order.username} đang ở trạng thái: Cần kiểm tra.`,
        'Hệ thống chưa xác nhận chắc chắn kết quả nên mình không tự kích hoạt lại để tránh cấp trùng.',
        'Bạn vào mục 4 "Đơn hàng của tôi" để kiểm tra lại sau, hoặc gõ "hỗ trợ" để admin đối chiếu nhé.');
    } else if (['pending', 'processing', 'pending_approval'].includes(order.status)) {
      lines.push(
        `Đơn cho username ${order.username} đang ở trạng thái: ${ORDER_STATUS_LABELS[order.status]}.`,
        order.status === 'pending_approval'
          ? 'Đơn chờ admin duyệt. Bot không nhận chuyển khoản hay ảnh chụp màn hình làm bằng chứng thanh toán.'
          : 'Bạn vào mục 4 "Đơn hàng của tôi" để kiểm tra trạng thái nhé.');
    } else if (order.status === 'expired') {
      lines.push(`Gói của username ${order.username} đã hết hạn. Bạn có thể kích hoạt lại nếu còn đủ điều kiện, hoặc liên hệ hỗ trợ nhé.`);
    } else {
      lines.push(`Đơn cho username ${order.username} chưa thành công (trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? order.status}). Bạn thử lại sau hoặc gõ "hỗ trợ" nhé.`);
    }
    return this.showMenu(userId, lines.join('\n'));
  }
  async onPostActivation(userId, norm, conv) {
    const username = conv.data.username;
    if (norm === '1') return this.startGuide(userId, username);
    if (norm === '2') return this.websitePersonalization(userId, username);
    if (norm === '3') return this.startBotPersonalization(userId, username);
    if (norm === '4') return this.startSupport(userId, { username, orderId: conv.data.orderId });
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }

  // ---------- guide / website / personalization ----------
  startGuide(userId, username) {
    const devices = ['iphone', 'android'].filter((d) => this.config.guide[d]);
    if (devices.length === 0) {
      return this.showMenu(userId, 'Hướng dẫn cài Gold chưa được cấu hình nội dung nên mình chưa thể gửi các bước cài đặt. Bạn liên hệ hỗ trợ giúp mình nhé.');
    }
    if (devices.length === 2) {
      const t = ['Bạn dùng thiết bị nào?', '1. iPhone', '2. Android', '0. Về menu'].join('\n');
      this.setStep(userId, 'guide_device', { username }, t);
      return [t];
    }
    return this.showGuide(userId, devices[0], username);
  }
  onGuideDevice(userId, norm, conv) {
    if (norm === '1') return this.showGuide(userId, 'iphone', conv.data.username);
    if (norm === '2') return this.showGuide(userId, 'android', conv.data.username);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  showGuide(userId, device, username) {
    const guide = this.config.guide[device];
    if (!guide) return this.showMenu(userId, 'Hướng dẫn cho thiết bị này chưa được cấu hình nội dung. Bạn liên hệ hỗ trợ giúp mình nhé.');
    const lines = [guide.title];
    if (username) lines.push(`Username đang quản lý: ${username}`);
    guide.steps.forEach((s, i) => lines.push(`Bước ${i + 1}: ${s}`));
    lines.push('1. Đã cài xong', '2. Gặp lỗi', '3. Xem lại hướng dẫn', '0. Về menu');
    const t = lines.join('\n');
    this.setStep(userId, 'guide', { device, username }, t);
    return [t];
  }
  onGuide(userId, norm, conv) {
    if (norm === '1') {
      this.audit('guide.customer-claimed-done', userId, conv.data.username);
      return this.showMenu(userId, 'Mình đã ghi nhận bạn báo đã cài xong. Nếu mở Locket chưa thấy Gold, bạn quay lại mục 5 để xem hướng dẫn hoặc gõ "hỗ trợ" nhé.');
    }
    if (norm === '2') {
      const t = 'Bạn gặp lỗi ở bước nào? Gửi số bước hoặc mô tả lỗi giúp mình nhé.';
      this.setStep(userId, 'guide_error', { ...conv.data }, t);
      return [t];
    }
    if (norm === '3') return this.showGuide(userId, conv.data.device, conv.data.username);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  onGuideError(userId, text, conv) {
    const id = newId('sup');
    this.store.put('supportRequests', id, {
      id, zaloUserId: userId, username: conv.data.username ?? null, orderId: null,
      text: `Lỗi cài Gold (${conv.data.device}): ${String(text).slice(0, 500)}`,
      status: 'open', createdAt: new Date(this.now()).toISOString(),
    });
    this.notifications?.enqueue('supportRequest', { username: conv.data.username, supportId: id, status: 'open' });
    const guide = this.config.guide[conv.data.device];
    const lines = ['Mình đã gửi thông tin lỗi cho hỗ trợ. Trong lúc chờ, bạn xem lại hướng dẫn bên dưới nhé.'];
    if (guide) { lines.push(guide.title); guide.steps.forEach((s, i) => lines.push(`Bước ${i + 1}: ${s}`)); }
    return this.showMenu(userId, lines.join('\n'));
  }
  websitePersonalization(userId, username) {
    const t = [
      `Bạn mở website cá nhân hóa tại: ${this.config.customerSiteUrl}`,
      username ? `Đăng nhập bằng username ${username} và mã truy cập của bạn.` : 'Đăng nhập bằng username và mã truy cập của bạn.',
      'Vì an toàn, link không chứa mã truy cập và bot không tự đăng nhập thay bạn.',
    ].join('\n');
    return this.showMenu(userId, t);
  }
  async startBotPersonalization(userId, username) {
    if (!username) return this.showManage(userId);
    if (this.management) {
      this.syncManagementOwners?.(userId);
      return this.management.start(userId);
    }
    const perm = await this.backend.checkPermission({ zaloUserId: userId, username, action: 'personalize' });
    if (!perm.allowed) return this.showMenu(userId, `Bạn chưa có quyền quản lý username ${username}. Hãy xác minh quyền trước nhé.`);
    const groups = Object.keys(this.config.personalizationGroups).filter((g) => this.config.personalizationGroups[g]);
    if (!groups.length) return this.showMenu(userId, 'Cá nhân hóa trong bot đang tạm tắt. Bạn dùng website giúp mình nhé.');
    const lines = [`Cá nhân hóa cho username: ${username}`, 'Bạn chọn mục muốn chỉnh:'];
    groups.forEach((g, i) => lines.push(`${i + 1}. ${this.config.personalizationGroupLabels[g] ?? g}`));
    lines.push('0. Về menu');
    const t = lines.join('\n');
    this.setStep(userId, 'personalize_group', { username, groups }, t);
    return [t];
  }
  async onPersonalizeGroup(userId, norm, conv) {
    const n = Number(norm);
    if (norm === '0') return this.showMenu(userId);
    const group = conv.data.groups[n - 1];
    if (!group) return this.invalid(userId, conv);
    const options = await this.backend.getPersonalizationOptions({ username: conv.data.username, group });
    const lines = [`${this.config.personalizationGroupLabels[group] ?? group} — username: ${conv.data.username}`];
    options.forEach((o, i) => lines.push(`${i + 1}. ${o.label}`));
    lines.push('0. Quay lại');
    const t = lines.join('\n');
    this.setStep(userId, 'personalize_option', { username: conv.data.username, group, options }, t);
    return [t];
  }
  async onPersonalizeOption(userId, norm, conv) {
    if (norm === '0') return this.startBotPersonalization(userId, conv.data.username);
    const option = conv.data.options[Number(norm) - 1];
    if (!option) return this.invalid(userId, conv);
    const perm = await this.backend.checkPermission({ zaloUserId: userId, username: conv.data.username, action: 'personalize' });
    if (!perm.allowed) return this.showMenu(userId, 'Bạn không còn quyền quản lý username này nên mình chưa áp dụng thay đổi.');
    await this.backend.applyPersonalization({ username: conv.data.username, group: conv.data.group, optionId: option.id, zaloUserId: userId });
    this.audit('personalize.applied', userId, conv.data.username);
    return this.showManageDetail(userId, conv.data.username, `Đã áp dụng "${option.label}" cho username ${conv.data.username}.`);
  }
  onPersonalizeChoice(userId, norm, conv) {
    if (norm === '1') return this.websitePersonalization(userId, conv.data.username);
    if (norm === '2') return this.startBotPersonalization(userId, conv.data.username);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }

  // ---------- manage / linking ----------
  showManage(userId) {
    const linked = this.linksFor(userId);
    if (!linked.length) {
      const t = ['Bạn chưa liên kết username nào với Zalo này.',
        '1. Liên kết username bằng mã truy cập', '0. Về menu'].join('\n');
      this.setStep(userId, 'manage', {}, t);
      return [t];
    }
    const lines = ['Username đã liên kết với Zalo của bạn:'];
    linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
    lines.push(`${linked.length + 1}. Liên kết thêm username`, '0. Về menu');
    const t = lines.join('\n');
    this.setStep(userId, 'manage', {}, t);
    return [t];
  }
  async onManage(userId, norm, conv) {
    const linked = this.linksFor(userId);
    if (norm === '0') return this.showMenu(userId);
    if (!linked.length && norm === '1') return this.startLink(userId);
    const n = Number(norm);
    if (Number.isInteger(n) && n >= 1 && n <= linked.length) return this.showManageDetail(userId, linked[n - 1].username);
    if (n === linked.length + 1) return this.startLink(userId);
    return this.invalid(userId, conv);
  }
  showManageDetail(userId, username, prefix) {
    const lines = [];
    if (prefix) lines.push(prefix);
    lines.push(`Username đang quản lý: ${username}`,
      '1. Thông tin tài khoản',
      '2. Cá nhân hóa trên website',
      '3. Cá nhân hóa ngay trong bot',
      '4. Hướng dẫn cài Gold',
      '5. Hủy liên kết Zalo này',
      '6. Liên hệ hỗ trợ',
      '0. Về menu');
    const t = lines.join('\n');
    this.setStep(userId, 'manage_detail', { username }, t);
    return [t];
  }
  async onManageDetail(userId, norm, conv) {
    const username = conv.data.username;
    if (!this.linksFor(userId).some((l) => l.username === username)) {
      return this.showMenu(userId, `Username ${username} không còn liên kết với Zalo này.`);
    }
    switch (norm) {
      case '1': {
        const perm = await this.backend.checkPermission({ zaloUserId: userId, username, action: 'view' });
        if (!perm.allowed) return this.showMenu(userId, `Bạn chưa có quyền xem username ${username}.`);
        const acc = await this.backend.getAccount({ username, zaloUserId: userId });
        const lines = [`Username: ${acc.username}`, `Gói: ${acc.plan ?? 'Chưa có số liệu'}`, `Trạng thái: ${acc.status}`];
        if (acc.expiresAt) lines.push(`Hạn đến: ${formatTimeVN(acc.expiresAt)}`);
        return this.showManageDetail(userId, username, lines.join('\n'));
      }
      case '2': return this.websitePersonalization(userId, username);
      case '3': return this.startBotPersonalization(userId, username);
      case '4': return this.startGuide(userId, username);
      case '5': return this.startUnlink(userId, username);
      case '6': return this.startSupport(userId, { username });
      case '0': return this.showMenu(userId);
      default: return this.invalid(userId, conv);
    }
  }
  startLink(userId) {
    if (!this.config.allowMultipleUsernames && this.linksFor(userId).length >= 1) {
      return this.showMenu(userId, 'Zalo này đã liên kết một username và hệ thống không cho liên kết thêm.');
    }
    const t = 'Bạn gửi username muốn liên kết nhé. Sau đó mình sẽ hỏi mã truy cập để xác minh quyền sở hữu.';
    this.setStep(userId, 'link_username', {}, t);
    return [t];
  }
  onLinkUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return ['Username chưa đúng định dạng. Bạn kiểm tra và gửi lại nhé.', conv.lastPrompt];
    const owner = this.linkOwner(username);
    if (owner?.zaloUserId === userId) return this.showManageDetail(userId, username, `Username ${username} đã liên kết với Zalo của bạn rồi.`);
    if (owner) return this.showMenu(userId, `Username ${username} đã được liên kết với một Zalo khác nên mình không thể tự chuyển quyền. Bạn gõ "hỗ trợ" để admin kiểm tra nhé.`);
    const t = `Bạn gửi mã truy cập của username ${username} để xác minh nhé. Mã chỉ dùng để kiểm tra, mình không lưu lại mã.`;
    this.setStep(userId, 'link_code', { username }, t);
    return [t];
  }
  async verifyCodeRateLimited(userId, username, code) {
    const key = `${userId}:${username}`;
    const rec = this.store.get('accessCodeAttempts', key) ?? { count: 0, lockedUntil: 0 };
    if (this.now() < rec.lockedUntil) return { ok: false, locked: true };
    let ok;
    try {
      ({ ok } = await this.backend.verifyAccessCode({ username, code, zaloUserId: userId }));
    } catch {
      return { ok: false, unavailable: true }; // not a wrong-code attempt
    }
    if (ok) { this.store.delete('accessCodeAttempts', key); return { ok: true }; }
    rec.count += 1;
    if (rec.count >= this.config.maxAccessCodeAttempts) {
      rec.lockedUntil = this.now() + this.config.accessCodeLockMs; rec.count = 0;
    }
    this.store.put('accessCodeAttempts', key, rec);
    return { ok: false, locked: this.now() < rec.lockedUntil };
  }
  async onLinkCode(userId, text, conv) {
    const username = conv.data.username;
    const owner = this.linkOwner(username);
    if (owner && owner.zaloUserId !== userId) {
      return this.showMenu(userId, `Username ${username} đã được liên kết với một Zalo khác nên mình không thể tự chuyển quyền. Bạn gõ "hỗ trợ" để admin kiểm tra nhé.`);
    }
    const result = await this.verifyCodeRateLimited(userId, username, String(text).trim());
    if (!result.ok) {
      if (result.unavailable) {
        return this.showMenu(userId, 'Hệ thống đang bận nên mình chưa kiểm tra được mã. Bạn thử lại sau ít phút nhé.');
      }
      return this.showMenu(userId, result.locked
        ? 'Bạn nhập sai mã nhiều lần nên mình tạm khóa xác minh một lúc. Thử lại sau hoặc gõ "hỗ trợ" nhé.'
        : 'Mã truy cập chưa đúng nên mình chưa liên kết. Bạn kiểm tra lại mã rồi thử lại từ mục 3 nhé.');
    }
    this.linkUsername(userId, username, 'access-code');
    return this.showManageDetail(userId, username, `Đã liên kết username ${username} với Zalo của bạn.`);
  }
  startUnlink(userId, username) {
    const link = this.linksFor(userId).find((l) => l.username === username);
    const last = Date.parse(link?.lastVerifiedAt ?? 0);
    if (this.now() - last > this.config.sensitiveReverifyMs) {
      const t = `Để hủy liên kết username ${username}, bạn gửi lại mã truy cập để xác minh nhé.`;
      this.setStep(userId, 'unlink_code', { username }, t);
      return [t];
    }
    const t = [`Bạn chắc chắn hủy liên kết Zalo này với username ${username}?`,
      'Việc này không xóa Locket, đơn hàng hay quyền lợi của bạn.',
      '1. Xác nhận hủy liên kết', '0. Quay lại'].join('\n');
    this.setStep(userId, 'unlink_confirm', { username }, t);
    return [t];
  }
  doUnlink(userId, username) {
    this.store.delete('links', `${userId}:${username}`);
    this.audit('link.removed', userId, username);
    return this.showMenu(userId, `Đã hủy liên kết Zalo này với username ${username}. Locket, đơn hàng và quyền lợi của bạn vẫn giữ nguyên.`);
  }
  onUnlinkConfirm(userId, norm, conv) {
    if (norm === '1') return this.doUnlink(userId, conv.data.username);
    if (norm === '0') return this.showManageDetail(userId, conv.data.username);
    return this.invalid(userId, conv);
  }
  async onUnlinkCode(userId, text, conv) {
    const result = await this.verifyCodeRateLimited(userId, conv.data.username, String(text).trim());
    if (!result.ok) return this.showMenu(userId, 'Mã truy cập chưa đúng nên mình chưa hủy liên kết.');
    return this.doUnlink(userId, conv.data.username);
  }

  // ---------- orders / support ----------
  showOrders(userId) {
    const orders = this.orders.forUser(userId);
    if (!orders.length) return this.showMenu(userId, 'Bạn chưa có đơn nào từ Zalo này.');
    const lines = ['Đơn hàng của bạn:'];
    orders.slice(0, 10).forEach((o, i) => {
      lines.push(`${i + 1}. ${o.code ?? o.id} — ${o.username} — ${o.packageCode} — ${formatVnd(o.price)} — ${ORDER_STATUS_LABELS[o.status] ?? o.status}`);
    });
    lines.push('Bạn nhấn số để xem chi tiết, hoặc 0 để về menu.');
    const t = lines.join('\n');
    this.setStep(userId, 'orders', { orderIds: orders.slice(0, 10).map((o) => o.id) }, t);
    return [t];
  }
  async onOrders(userId, norm, conv) {
    if (norm === '0') return this.showMenu(userId);
    const id = conv.data.orderIds[Number(norm) - 1];
    const order = id ? this.orders.byId(id) : null;
    if (!order || order.zaloUserId !== userId) return this.invalid(userId, conv);
    return this.showOrderDetail(userId, order);
  }
  showOrderDetail(userId, order, prefix) {
    const lines = [];
    if (prefix) lines.push(prefix);
    lines.push(
      `Mã đơn: ${order.code ?? order.id}`,
      `Username: ${order.username}`,
      `Gói: ${order.packageCode}`,
      `Giá: ${formatVnd(order.price)}`,
      `Trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? order.status}`,
      `Cập nhật: ${formatTimeVN(order.updatedAt)}`,
    );
    if (order.expiresAt) lines.push(`Hạn đến: ${formatTimeVN(order.expiresAt)}`);
    if (order.attempts?.length) {
      lines.push('Lịch sử xử lý:');
      order.attempts.forEach((a) => lines.push(`- ${formatTimeVN(a.at)}: ${a.action} → ${a.result}`));
    }
    lines.push('1. Kiểm tra trạng thái', '2. Liên hệ hỗ trợ về đơn này', '0. Về menu');
    const t = lines.join('\n');
    this.setStep(userId, 'order_detail', { orderId: order.id, username: order.username }, t);
    return [t];
  }
  async onOrderDetail(userId, norm, conv) {
    const order = this.orders.byId(conv.data.orderId);
    if (!order || order.zaloUserId !== userId) return this.showMenu(userId, 'Mình không tìm thấy đơn này trong tài khoản Zalo của bạn.');
    if (norm === '0') return this.showMenu(userId);
    if (norm === '2') return this.startSupport(userId, { username: order.username, orderId: order.id });
    if (norm !== '1') return this.invalid(userId, conv);
    if (['completed', 'failed', 'cancelled', 'expired'].includes(order.status)) {
      return this.showOrderDetail(userId, order, 'Đơn đã ở trạng thái cuối.');
    }
    const backendOrder = await this.backend.getOrderStatus({ idempotencyKey: order.idempotencyKey, zaloUserId: userId }).catch(() => null);
    if (!backendOrder) {
      const review = this.orders.update(order, { status: 'review' });
      return this.showOrderDetail(userId, review, 'Hệ thống chưa xác nhận được trạng thái đơn: Cần kiểm tra.');
    }
    const saved = this.saveBackendOrder(order, backendOrder);
    if (saved.status === 'completed') return this.reportOrder(userId, saved, null, backendOrder);
    return this.showOrderDetail(userId, saved, 'Đã cập nhật trạng thái mới nhất.');
  }
  startSupport(userId, { username, orderId }) {
    const known = username ?? this.knownUsername(userId);
    const lines = ['Bạn mô tả vấn đề cần hỗ trợ nhé.'];
    if (known) lines.push(`Username đang quản lý: ${known}`);
    if (orderId) lines.push(`Đơn liên quan: ${this.orders.byId(orderId)?.code ?? orderId}`);
    const t = lines.join('\n');
    this.setStep(userId, 'support_text', { username: known, orderId: orderId ?? null }, t);
    return [t];
  }
  async onSupportText(userId, text, conv) {
    const id = newId('sup');
    this.store.put('supportRequests', id, {
      id, zaloUserId: userId, username: conv.data.username ?? null,
      orderId: conv.data.orderId ?? null, text: String(text).slice(0, 1000),
      status: 'open', createdAt: new Date(this.now()).toISOString(),
    });
    this.notifications?.enqueue('supportRequest', { username: conv.data.username, supportId: id, status: 'open' });
    // Backend support-create (best-effort: local record + owner notification
    // already exist; a backend failure must not lose the request).
    try {
      await this.backend.createSupport?.({
        zaloUserId: userId, username: conv.data.username ?? null,
        orderId: conv.data.orderId ?? null,
        text: String(text).slice(0, 1000), localId: id,
      });
    } catch { this.logger?.warn('Chưa gửi được yêu cầu hỗ trợ lên hệ thống, đã giữ bản local'); }
    return this.showMenu(userId, `Mình đã gửi yêu cầu hỗ trợ (mã ${id}) cho admin. Admin sẽ liên hệ lại với bạn nhé.`);
  }
}
