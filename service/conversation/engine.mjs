// Deterministic conversation engine. No AI decides sensitive API calls:
// every issuance goes through the backend client after an explicit
// confirmation screen, with an idempotency key claimed before any await.
import { normalizeText, formatVnd, formatTimeVN, newId, sleep } from '../util.mjs';
import { OrderBook, ORDER_STATUS_LABELS, idempotencyKeyFor } from '../orders/orders.mjs';
import { GROUP_KEYWORDS, GROUP_KEYWORD_LABEL } from './keywords.mjs';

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
      zaloUserId: userId, step, data, recentGroups: prev.recentGroups ?? [],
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
  rememberUsername(userId, username) {
    if (!username) return;
    const prev = this.conv(userId) ?? { zaloUserId: userId, step: 'menu', data: {}, stepToken: 0 };
    this.store.put('conversations', userId, { ...prev, managedUsername: username });
  }
  rememberGroup(userId, group) {
    if (!group || !GROUP_KEYWORD_LABEL[group]) return;
    const prev = this.conv(userId) ?? { zaloUserId: userId, step: 'menu', data: {}, stepToken: 0 };
    const recent = [group, ...(prev.recentGroups ?? []).filter((g) => g !== group)].slice(0, 4);
    this.store.put('conversations', userId, { ...prev, recentGroups: recent });
  }
  knownUsername(userId) {
    return this.conv(userId)?.managedUsername ?? this.linksFor(userId)[0]?.username ?? null;
  }
  audit(action, userId, username) {
    const id = newId('aud');
    this.store.put('audit', id, { id, action, zaloUserId: userId, username: username ?? null, at: new Date(this.now()).toISOString() });
  }

  // ---------- texts ----------
  menuText(userId, accounts = null) {
    const linked = this.linksFor(userId);
    const known = this.knownUsername(userId);
    const labels = this.config.menuLabels ?? {};
    const lines = ['LOCKET STUDIO', ''];
    if (linked.length) {
      lines.push('Locket của bạn:');
      for (const l of linked) {
        const acc = accounts?.get?.(l.username);
        let detail = '';
        if (acc?.plan) detail += ` — ${acc.plan}`;
        if (acc?.expiresAt) {
          const diff = Date.parse(acc.expiresAt) - this.now();
          detail += Number.isNaN(diff) ? '' : diff <= 0
            ? ' — đã hết hạn' : ` — còn khoảng ${Math.ceil(diff / 86400000)} ngày`;
        }
        lines.push(`• ${l.username}${l.username === known ? ' (đang chọn)' : ''}${detail}`);
      }
      lines.push('');
    } else {
      lines.push(this.config.greeting || 'Chào bạn! Dùng thử Gold 24 giờ miễn phí, hoặc xem bảng giá bên dưới.', '');
    }
    lines.push(
      `1. ${labels.trial || 'Dùng thử Gold 24 giờ'}`,
      `2. ${labels.paid || 'Bảng giá và mua Gold'}`,
      known ? `3. Quản lý ${known}` : '3. Locket của tôi',
      '4. Đơn hàng của tôi',
      `5. ${labels.guide || 'Hướng dẫn cài Gold'}`,
      `6. ${labels.support || 'Liên hệ hỗ trợ'}`);
    if (known) {
      lines.push('', `Thao tác nhanh cho ${known}:`,
        '7. Cài Gold (DNS)', '8. Cài khóa AI', '9. Ghi chú', '10. Khung ảnh');
    }
    const recent = (this.conv(userId)?.recentGroups ?? [])
      .map((g) => GROUP_KEYWORD_LABEL[g]).filter(Boolean);
    const hint = recent.length
      ? `Gõ nhanh mục vừa dùng: ${recent.join(', ')}. Hoặc: giá, hỗ trợ, menu.`
      : 'Gửi số để chọn, hoặc gõ nhanh: ghi chú, khung, dns, ai, giá, hỗ trợ.';
    lines.push('', hint);
    return lines.join('\n');
  }
  async showMenu(userId, prefix) {
    let accounts = null;
    const linked = this.linksFor(userId);
    if (linked.length && typeof this.management?.backend?.getOverview === 'function') {
      try {
        this.syncManagementOwners?.(userId);
        const r = await Promise.race([
          this.management.backend.getOverview({ zaloUserId: userId }),
          new Promise((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
        if (r?.accounts) accounts = new Map(r.accounts.map((a) => [a.username, a]));
      } catch { accounts = null; } // home must render even if overview is down
    }
    const text = this.menuText(userId, accounts);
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
      'BẢNG GIÁ LOCKET GOLD', '',
      `Gói ${this.config.packageNames.year}: ${formatVnd(this.config.prices.year)}`,
      `Gói ${this.config.packageNames.lifetime}: ${formatVnd(this.config.prices.lifetime)}`, '',
      'Chọn gói để liên hệ admin mua trực tiếp:',
      `1. Mua gói ${this.config.packageNames.year}`,
      `2. Mua gói ${this.config.packageNames.lifetime}`,
      '3. Dùng thử Gold 24 giờ', '',
      '0. Quay lại',
    ].join('\n');
  }
  contactText(packageKey, username = null) {
    const template = username
      ? `Chào admin, mình muốn mua Locket Gold ${this.config.packageNames[packageKey]} cho username ${username}.`
      : `Chào admin, mình muốn mua Locket Gold ${this.config.packageNames[packageKey]}.`;
    return [
      'LIÊN HỆ MUA GOLD', '',
      `Gói bạn chọn: ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`,
      `Username: ${username ?? 'Chưa quyết định'}`, '',
      'Mở Zalo chính thức của admin để được hỗ trợ mua:',
      this.config.adminContactUrl, '',
      'Bạn có thể sao chép lời nhắn:',
      `“${template}”`, '',
      '1. Mua cho username khác',
      '0. Quay lại bảng giá',
    ].join('\n');
  }
  /** Paid package chosen: pick which username it is for (linked list,
   *  type another, or not decided yet) so the admin template names the
   *  right username. Never creates an order or charges anything. */
  showPriceUsername(userId, packageKey) {
    const linked = this.linksFor(userId).map((l) => l.username);
    const lines = [
      'MUA GOLD — CHỌN USERNAME', '',
      `Gói bạn chọn: ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`, '',
      'Bạn muốn mua gói này cho username nào?', '',
    ];
    linked.forEach((u, i) => lines.push(`${i + 1}. ${u}`));
    lines.push(`${linked.length + 1}. Nhập username khác`,
      `${linked.length + 2}. Chưa quyết định username`, '',
      '0. Quay lại bảng giá');
    const t = lines.join('\n');
    this.setStep(userId, 'price_username', { packageKey, usernames: linked }, t);
    return [t];
  }
  showPriceContact(userId, packageKey, username) {
    const t = this.contactText(packageKey, username);
    this.setStep(userId, 'price_contact', { packageKey, username }, t);
    return [t];
  }

  // ---------- entry ----------
  async handle(event) {
    try {
      return await this.#handleInner(event);
    } catch (err) {
      // A backend outage must still answer the customer instead of leaving
      // the chat silent (the event is already marked processed, so there
      // is no redelivery to rely on).
      this.logger?.warn('Xử lý tin nhắn thất bại',
        { error: String(err?.code ?? err?.name ?? 'unknown').slice(0, 80) });
      if (!event?.zaloUserId || event.isOwn || event.isGroup) return [];
      return this.showMenu(event.zaloUserId,
        'Hệ thống đang bận hoặc mất kết nối. Bạn thử lại sau ít phút nhé; chưa có thay đổi mới nào được lưu.');
    }
  }

  async #handleInner(event) {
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
    if (norm === 'duyet') return this.showMenu(zaloUserId, 'Lệnh này chưa dùng được ở bước hiện tại. Bạn có thể chọn một mục bên dưới hoặc gõ menu.');
    if (norm === 'ho tro') {
      this.management?.clearSession?.(zaloUserId);
      return this.startSupport(zaloUserId, {});
    }
    if (norm.startsWith('ho tro ') && norm.length > 7) {
      // One-message support: "hỗ trợ <vấn đề>" attaches known context.
      this.management?.clearSession?.(zaloUserId);
      const issue = String(text).trim().replace(/^\S+\s+\S+\s+/, '').trim() || String(text).trim();
      return this.onSupportText(zaloUserId, issue,
        { data: { username: this.knownUsername(zaloUserId), orderId: null } });
    }
    if (['faq', 'cau hoi thuong gap', 'cau hoi'].includes(norm) && this.config.faqText) {
      return this.showMenu(zaloUserId, this.config.faqText);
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
      return ['Bước này không còn hiệu lực. Hãy dùng danh sách mới nhất bên dưới để tiếp tục.', conv.lastPrompt || this.menuText(zaloUserId)];
    }
    // Operation-session expiry is separate from order state: orders persist,
    // but an expired confirmation screen can no longer confirm anything.
    if (conv && conv.step !== 'menu' && this.now() > conv.expiresAt) {
      return this.showMenu(zaloUserId, 'Phiên thao tác đã hết hạn. Vui lòng mở lại mục cần dùng. Đơn đã tạo và dữ liệu đã lưu vẫn được giữ nguyên.');
    }

    if (['menu', 'bat dau', 'start', 'trang chu', 'home'].includes(norm)) return this.showMenu(zaloUserId);
    const NAV_STEPS = ['menu', 'price', 'price_contact', 'post_activation', 'orders', 'orders_empty', 'manage', 'manage_detail'];
    if (NAV_STEPS.includes(conv?.step ?? 'menu')) {
      const groupByKeyword = GROUP_KEYWORDS;
      if (['dung thu', 'kich hoat', 'trial'].includes(norm)) return this.startActivation(zaloUserId);
      if (['quan ly', 'locket cua toi', 'ca nhan hoa'].includes(norm)) return this.startManagement(zaloUserId);
      if (['don hang', 'don cua toi'].includes(norm)) return this.showOrders(zaloUserId);
      if (['huong dan', 'cai gold', 'cach cai'].includes(norm)) {
        return this.startGuide(zaloUserId, this.knownUsername(zaloUserId));
      }
      const group = groupByKeyword[norm];
      if (group) {
        const username = this.knownUsername(zaloUserId);
        if (username && this.management?.startAt) {
          this.syncManagementOwners?.(zaloUserId);
          return this.management.startAt(zaloUserId, username, group);
        }
        return this.startManagement(zaloUserId);
      }
    }
    if (norm === 'huy') {
      return this.showMenu(zaloUserId, 'Đã dừng thao tác. Chưa có thay đổi mới nào được lưu.');
    }
    if (norm === 'quay lai') return this.goBack(zaloUserId);

    const step = conv?.step ?? 'menu';
    if (PRICE_KEYWORDS.test(norm) && ['menu', 'price', 'post_activation', 'orders', 'orders_empty', 'manage', 'manage_detail'].includes(step)) {
      const t = this.priceText();
      this.setStep(zaloUserId, 'price', {}, t);
      return [t];
    }

    switch (step) {
      case 'menu': return this.onMenu(zaloUserId, norm, text);
      case 'price': return this.onPrice(zaloUserId, norm);
      case 'price_username': return this.onPriceUsername(zaloUserId, norm, conv);
      case 'price_username_input': return this.onPriceUsernameInput(zaloUserId, text, conv);
      case 'price_contact': return this.onPriceContact(zaloUserId, norm, conv);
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
      case 'orders_empty': return this.onOrdersEmpty(zaloUserId, norm, conv);
      case 'order_detail': return this.onOrderDetail(zaloUserId, norm, conv);
      case 'support_text': return this.onSupportText(zaloUserId, text, conv);
      default: return this.showMenu(zaloUserId);
    }
  }

  invalid(userId, conv) {
    return ['Lựa chọn chưa hợp lệ. Gửi số đang có trong danh sách bên dưới, hoặc gõ menu để về trang chính.',
      conv?.lastPrompt || this.menuText(userId)];
  }
  goBack(userId) {
    const step = this.conv(userId)?.step;
    if (['price_username', 'price_username_input', 'price_contact'].includes(step)) {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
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
      case '7': case '8': case '9': case '10': {
        const group = { 7: 'dns', 8: 'ai', 9: 'notes', 10: 'frames' }[norm];
        const username = this.knownUsername(userId);
        if (username && this.management?.startAt) {
          this.syncManagementOwners?.(userId);
          return this.management.startAt(userId, username, group);
        }
        return this.startManagement(userId);
      }
      default: return this.invalid(userId, this.conv(userId));
    }
  }
  async onPrice(userId, norm) {
    if (norm === '1' || norm === '2') {
      // Paid choices NEVER create orders / charge / activate.
      const key = norm === '1' ? 'year' : 'lifetime';
      const known = this.knownUsername(userId);
      if (known) return this.showPriceContact(userId, key, known);
      if (!this.linksFor(userId).length) {
        const t = ['MUA GOLD — NHẬP USERNAME', '',
          `Gói bạn chọn: ${this.config.packageNames[key]}`,
          `Giá: ${formatVnd(this.config.prices[key])}`, '',
          'Gửi username Locket bạn muốn mua gói này.',
          'Ví dụ: ten.cua.ban',
          'Chưa quyết định thì gõ: chưa', '',
          '0. Quay lại bảng giá'].join('\n');
        this.setStep(userId, 'price_username_input', { packageKey: key }, t);
        return [t];
      }
      return this.showPriceUsername(userId, key);
    }
    if (norm === '3') return this.startActivation(userId);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, this.conv(userId));
  }
  onPriceUsername(userId, norm, conv) {
    const { packageKey, usernames } = conv.data;
    if (norm === '0') {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    const n = Number(norm);
    if (Number.isInteger(n) && n >= 1 && n <= usernames.length) {
      return this.showPriceContact(userId, packageKey, usernames[n - 1]);
    }
    if (n === usernames.length + 1) {
      const t = ['MUA GOLD — NHẬP USERNAME', '',
        `Gói bạn chọn: ${this.config.packageNames[packageKey]}`, '',
        'Gửi username Locket bạn muốn mua gói này.',
        'Ví dụ: ten.cua.ban', '',
        'Nhập đúng username, không gửi tên hiển thị hoặc mật khẩu.', '',
        'Gõ hủy để dừng hoặc quay lại để trở về bảng giá.'].join('\n');
      this.setStep(userId, 'price_username_input', { packageKey }, t);
      return [t];
    }
    if (n === usernames.length + 2) return this.showPriceContact(userId, packageKey, null);
    return this.invalid(userId, conv);
  }
  onPriceUsernameInput(userId, text, conv) {
    if (normalizeText(text) === '0') {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    if (['chua', 'chua quyet dinh'].includes(normalizeText(text))) {
      return this.showPriceContact(userId, conv.data.packageKey, null);
    }
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      return ['Username chưa hợp lệ. Yêu cầu: 3–30 ký tự gồm chữ thường, số, dấu chấm hoặc gạch dưới. Hãy kiểm tra và gửi lại.', conv.lastPrompt];
    }
    return this.showPriceContact(userId, conv.data.packageKey, username);
  }
  onPriceContact(userId, norm, conv) {
    if (norm === '1') return this.showPriceUsername(userId, conv.data.packageKey);
    if (norm === '0') {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    return this.invalid(userId, conv);
  }

  // ---------- activation ----------
  async startActivation(userId) {
    if (!this.config.toggles.trialIntake) {
      return this.showMenu(userId, 'Tính năng dùng thử 24 giờ đang tạm dừng. Bạn có thể xem bảng giá hoặc liên hệ hỗ trợ.');
    }
    const offer = await this.backend.getTrialOffer();
    if (offer.price > 0 || offer.requiresPayment) {
      return this.showMenu(userId, 'Chưa thể tiếp tục gói dùng thử này. Vui lòng liên hệ admin để kiểm tra; bot chưa tạo giao dịch thanh toán.');
    }
    const intro = [
      'DÙNG THỬ GOLD 24 GIỜ', '',
      ...(offer.benefits?.length ? offer.benefits : (this.config.trialBenefits ?? [])),
      'Chi phí: không cần chuyển khoản.', '',
      ...(offer.conditions?.length ? offer.conditions : (this.config.trialConditions ?? [])),
      '',
    ];
    const linked = this.linksFor(userId);
    if (linked.length === 1) {
      return this.prepareConfirmation(userId, linked[0].username, offer);
    }
    if (linked.length) {
      const lines = [...intro, 'Bạn muốn kích hoạt cho username nào?', ''];
      linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
      lines.push(`${linked.length + 1}. Dùng username khác`, '', '0. Quay lại');
      const t = lines.join('\n');
      this.setStep(userId, 'activation_choose', { offer }, t);
      return [t];
    }
    const t = [...intro,
      'NHẬP USERNAME LOCKET', '',
      'Gửi username Locket bạn muốn kích hoạt.',
      'Ví dụ: ten.cua.ban', '',
      'Nhập đúng username, không gửi tên hiển thị hoặc mật khẩu.', '',
      'Gõ hủy để dừng hoặc quay lại để trở về bước trước.',
    ].join('\n');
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
      const t = ['NHẬP USERNAME LOCKET', '',
        'Gửi username Locket bạn muốn kích hoạt.',
        'Ví dụ: ten.cua.ban', '',
        'Nhập đúng username, không gửi tên hiển thị hoặc mật khẩu.', '',
        'Gõ hủy để dừng hoặc quay lại để trở về bước trước.'].join('\n');
      this.setStep(userId, 'activation_username', { offer: conv.data.offer }, t);
      return [t];
    }
    return this.invalid(userId, conv);
  }
  async onActivationUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      return ['Username chưa hợp lệ. Yêu cầu: 3–30 ký tự gồm chữ thường, số, dấu chấm hoặc gạch dưới. Hãy kiểm tra và gửi lại.', conv.lastPrompt];
    }
    return this.prepareConfirmation(userId, username, conv.data.offer);
  }
  async prepareConfirmation(userId, username, offer) {
    const check = await this.backend.checkUsername({ username, zaloUserId: userId });
    if (!check.formatValid) return this.showMenu(userId, 'Username chưa hợp lệ. Vui lòng gửi đúng username Locket, ví dụ ten.cua.ban.');
    const owner = this.linkOwner(username);
    if ((check.ownedByOther || (owner && owner.zaloUserId !== userId)) && (!owner || owner.zaloUserId !== userId)) {
      const t = [
        'CẦN XÁC MINH QUYỀN QUẢN LÝ', '',
        `Username: ${username}`, '',
        'Cần xác minh quyền quản lý username này trước khi tiếp tục.', '',
        '1. Liên kết bằng mã truy cập',
        '2. Liên hệ hỗ trợ', '',
        '0. Quay lại',
      ].join('\n');
      this.setStep(userId, 'activation_owned', { username, offer }, t);
      return [t];
    }
    if (check.hasPendingOrder || this.orders.hasPendingForUsername(username)) {
      return this.showMenu(userId, `Username ${username} đã có một yêu cầu đang xử lý. Bạn có thể kiểm tra đơn hiện có; không cần tạo thêm.`);
    }
    if (!check.eligible) {
      return this.showMenu(userId, check.reason ?? `Username ${username} hiện chưa đủ điều kiện dùng thử 24 giờ. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
    }
    const t = [
      'KIỂM TRA TRƯỚC KHI KÍCH HOẠT', '',
      `Username: ${username}`,
      'Gói: dùng thử Gold 24 giờ',
      'Chi phí: không cần chuyển khoản', '',
      offer.approval === 'manual' ? 'Yêu cầu sẽ được gửi để xét duyệt.' : 'Hệ thống sẽ xử lý sau khi bạn xác nhận.', '',
      '1. Xác nhận kích hoạt',
      '0. Quay lại chỉnh username',
    ].join('\n');
    this.setStep(userId, 'activation_confirm',
      { username, offer, clientRequestId: newId('req') }, t);
    return [t];
  }
  async onActivationOwned(userId, norm, conv) {
    if (norm === '1') {
      const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Username: ${conv.data.username}`, '',
        'Gửi mã truy cập của tài khoản này để tiếp tục.',
        'Không gửi mật khẩu Locket hoặc mã OTP.', '',
        'Gõ hủy để dừng.'].join('\n');
      this.setStep(userId, 'link_code', { username: conv.data.username }, t);
      return [t];
    }
    if (norm === '2') return this.startSupport(userId, { username: conv.data.username });
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  async onActivationConfirm(userId, norm, conv) {
    if (norm === '0' || norm === '2') return this.startActivation(userId);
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
    if (!created) return this.reportOrder(userId, order, 'Yêu cầu này đã được ghi nhận trước đó. Bot sẽ mở thông tin đơn hiện có.');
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
      } else if (['NOT_ELIGIBLE', 'INELIGIBLE', 'INVALID_INPUT', 'FORBIDDEN', 'CONFLICT'].includes(err.code)) {
        // Definitive refusal (e.g. trial already used): close the local
        // order and show the backend's customer-safe reason instead of a
        // generic failure.
        const failed = this.orders.update(order, { status: 'failed' });
        this.notifications?.enqueue('activationFailure', { source: 'Zalo', username, packageCode: offer.packageCode, status: 'failed' });
        return this.showMenu(userId, err.message
          ?? `Username ${username} hiện chưa đủ điều kiện dùng thử 24 giờ. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
      } else {
        // System-side failure (not installed / rate limited / unauthorized /
        // unavailable): the order was not definitively refused, so park it
        // in review ("Cần kiểm tra") instead of claiming it failed.
        const review = this.orders.update(order, { status: 'review' });
        this.notifications?.enqueue('activationFailure', { source: 'Zalo', username, packageCode: offer.packageCode, status: 'review' });
        this.logger?.warn('Tạo đơn dùng thử gặp lỗi hệ thống',
          { error: String(err?.code ?? 'UNAVAILABLE') });
        return this.reportOrder(userId, review);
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
      const frames = [];
      if (prefix) frames.push(prefix);
      frames.push([
        'KÍCH HOẠT THÀNH CÔNG', '',
        `Username: ${order.username}`,
        'Gói: Gold 24 giờ',
        `Mã đơn: ${order.code ?? order.id}`,
        `Hết hạn: ${formatTimeVN(order.expiresAt)}`,
        ...(this.config.postActivationMessage
          ? ['', this.config.postActivationMessage] : []),
      ].join('\n'));
      const access = [];
      if (backendOrder?.allowDns && backendOrder.dnsUrl) {
        access.push('Link hồ sơ cài Gold (DNS):', backendOrder.dnsUrl, '');
      }
      if (backendOrder?.allowAccessCode && backendOrder.accessCode) {
        access.push('Mã truy cập:', backendOrder.accessCode, '');
      }
      if (access.length) {
        frames.push(['THÔNG TIN CÀI ĐẶT VÀ TRUY CẬP', '', `Username: ${order.username}`, '',
          ...access,
          'Giữ riêng thông tin này. Mã truy cập dùng để quản lý Locket của bạn.'].join('\n'));
      }
      const next = [
        'BẠN MUỐN LÀM GÌ TIẾP THEO?', '',
        '1. Hướng dẫn cài Gold',
        '2. Cài khóa AI',
        '3. Xem lại mã truy cập',
        '4. Cá nhân hóa trên website',
        '5. Cá nhân hóa trong bot',
        '6. Liên hệ hỗ trợ', '',
        '0. Về menu chính',
      ].join('\n');
      frames.push(next);
      this.setStep(userId, 'post_activation', { username: order.username, orderId: order.id }, next);
      return frames;
    }
    if (order.status === 'review') {
      lines.push(
        `Yêu cầu cho username ${order.username} đang được kiểm tra kết quả. Bot chưa gửi lại yêu cầu để tránh kích hoạt trùng. Bạn có thể kiểm tra trạng thái hoặc liên hệ hỗ trợ.`);
    } else if (order.status === 'pending_approval') {
      lines.push(`Yêu cầu cho username ${order.username} đang chờ duyệt. Bạn có thể theo dõi trong Đơn hàng của tôi.`);
    } else if (['pending', 'processing'].includes(order.status)) {
      lines.push(
        'ĐANG KÍCH HOẠT', '',
        `Username: ${order.username}`,
        `Mã đơn: ${order.code ?? order.id}`, '',
        'Yêu cầu đã được ghi nhận. Bạn không cần gửi lại.',
        'Bạn có thể mở Đơn hàng của tôi để kiểm tra kết quả.');
    } else if (order.status === 'expired') {
      lines.push(`Gói của username ${order.username} đã hết hạn. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
    } else {
      lines.push(`Chưa kích hoạt được username ${order.username}. Trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? 'Chưa xác định'}. Bạn có thể liên hệ hỗ trợ.`);
    }
    return this.showMenu(userId, lines.join('\n'));
  }
  async onPostActivation(userId, norm, conv) {
    const username = conv.data.username;
    if (norm === '1') return this.startGuide(userId, username);
    if (norm === '2' || norm === '3') {
      // Deep-link into the management handler (AI group / access-code
      // confirmation); it re-checks ownership before anything sensitive.
      if (this.management?.startAt) {
        this.syncManagementOwners?.(userId);
        return this.management.startAt(userId, username, norm === '2' ? 'ai' : 'access-code');
      }
      return this.startBotPersonalization(userId, username);
    }
    if (norm === '4') return this.websitePersonalization(userId, username);
    if (norm === '5') return this.startBotPersonalization(userId, username);
    if (norm === '6') return this.startSupport(userId, { username, orderId: conv.data.orderId });
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }

  // ---------- guide / website / personalization ----------
  guideFor(device) {
    // Admin-configured guide wins; otherwise the approved built-in guide.
    // A null admin guide must never make the home guide a dead end.
    return this.config.guide?.[device] ?? this.config.managementGuide?.[device] ?? null;
  }
  startGuide(userId, username) {
    // iOS only (owner decision 2026-12-16): no Android guide or option.
    if (!this.guideFor('iphone')?.steps?.length) {
      return this.showMenu(userId, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    }
    return this.showGuide(userId, 'iphone', username);
  }
  onGuideDevice(userId, norm, conv) {
    if (norm === '1') return this.showGuide(userId, 'iphone', conv.data.username);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  showGuide(userId, device, username) {
    const guide = this.guideFor(device);
    if (!guide) return this.showMenu(userId, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    const lines = ['HƯỚNG DẪN CÀI GOLD', '', guide.title];
    if (username) lines.push('', `Username: ${username}`);
    lines.push('');
    guide.steps.forEach((s) => lines.push(s, ''));
    lines.push('1. Tôi đã cài xong', '2. Tôi đang gặp lỗi', '3. Xem lại hướng dẫn', '', '0. Quay lại');
    const t = lines.join('\n');
    this.setStep(userId, 'guide', { device, username }, t);
    return [t];
  }
  onGuide(userId, norm, conv) {
    if (norm === '1') {
      this.audit('guide.customer-claimed-done', userId, conv.data.username);
      return this.showMenu(userId, 'BẠN ĐÃ HOÀN THÀNH HƯỚNG DẪN\n\nĐã ghi nhận bạn xác nhận cài xong.\nBạn có thể bắt đầu cá nhân hóa Locket hoặc mở lại hướng dẫn khi cần.');
    }
    if (norm === '2') {
      const t = ['BẠN ĐANG GẶP VẤN ĐỀ NÀO?', '', 'Gửi số bước hoặc mô tả vấn đề bạn đang gặp.', 'Nếu gửi ảnh lỗi, hãy che mã truy cập và thông tin riêng.', '', 'Gõ hủy để quay lại.'].join('\n');
      this.setStep(userId, 'guide_error', { ...conv.data }, t);
      return [t];
    }
    if (norm === '3') return this.showGuide(userId, conv.data.device, conv.data.username);
    if (norm === '0') {
      return conv.data.username
        ? this.showManageDetail(userId, conv.data.username)
        : this.showMenu(userId);
    }
    return this.invalid(userId, conv);
  }
  async onGuideError(userId, text, conv) {
    const id = newId('sup');
    const body = `Lỗi cài Gold (${conv.data.device}): ${String(text).slice(0, 500)}`;
    this.store.put('supportRequests', id, {
      id, zaloUserId: userId, username: conv.data.username ?? null, orderId: null,
      text: body,
      status: 'open', createdAt: new Date(this.now()).toISOString(),
    });
    this.notifications?.enqueue('supportRequest', { username: conv.data.username, supportId: id, status: 'open' });
    // Same backend support channel as the support flow; best-effort so a
    // backend outage never blocks the guide reply.
    try {
      await this.backend.createSupport?.({
        zaloUserId: userId, username: conv.data.username ?? null, text: body,
      });
    } catch (err) {
      this.logger?.warn('Chưa gửi được yêu cầu hỗ trợ cài Gold lên hệ thống',
        { error: String(err?.code ?? 'UNAVAILABLE') });
    }
    const guide = this.config.guide[conv.data.device];
    const lines = ['ĐÃ TIẾP NHẬN YÊU CẦU', '', `Mã hỗ trợ: ${id}`, '',
      'Yêu cầu đã được ghi nhận trên hệ thống. Trong lúc chờ, bạn có thể xem lại hướng dẫn bên dưới.'];
    if (guide) { lines.push('', guide.title, ''); guide.steps.forEach((s) => lines.push(s, '')); }
    return this.showMenu(userId, lines.join('\n'));
  }
  websitePersonalization(userId, username) {
    const t = [
      'CÁ NHÂN HÓA TRÊN WEBSITE', '',
      ...(username ? [`Username: ${username}`, ''] : []),
      'Mở trang quản lý:',
      this.config.customerSiteUrl, '',
      'Đăng nhập bằng username và mã truy cập của bạn, sau đó chọn mục muốn chỉnh và lưu thay đổi.', '',
      'Bạn cũng có thể tiếp tục chỉnh ngay trong bot.',
    ].join('\n');
    return this.showMenu(userId, t);
  }
  async startBotPersonalization(userId, username) {
    if (!username) return this.showManage(userId);
    if (this.management) {
      this.syncManagementOwners?.(userId);
      return this.management.start(userId);
    }
    // No management module wired: there is no generic personalization
    // backend method (the customer allowlist rejects it), so point to the
    // website instead of calling a method that always fails.
    return this.websitePersonalization(userId, username);
  }
  async onPersonalizeGroup(userId, norm, conv) {
    return this.websitePersonalization(userId, conv.data.username);
  }
  async onPersonalizeOption(userId, norm, conv) {
    return this.websitePersonalization(userId, conv.data.username);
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
      const t = ['LOCKET CỦA TÔI', '',
        'Bạn chưa liên kết tài khoản Locket với Zalo này.', '',
        '1. Dùng thử Gold 24 giờ',
        '2. Liên kết Locket đã có bằng mã truy cập',
        '3. Liên hệ hỗ trợ', '',
        '0. Về menu chính'].join('\n');
      this.setStep(userId, 'manage', {}, t);
      return [t];
    }
    const lines = ['CHỌN LOCKET MUỐN QUẢN LÝ', ''];
    linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
    if (this.config.allowMultipleUsernames) lines.push('', `${linked.length + 1}. Liên kết thêm Locket`);
    lines.push('0. Về menu chính');
    const t = lines.join('\n');
    this.setStep(userId, 'manage', {}, t);
    return [t];
  }
  async onManage(userId, norm, conv) {
    const linked = this.linksFor(userId);
    if (norm === '0') return this.showMenu(userId);
    if (!linked.length && norm === '1') return this.startActivation(userId);
    if (!linked.length && norm === '2') return this.startLink(userId);
    if (!linked.length && norm === '3') return this.startSupport(userId, {});
    const n = Number(norm);
    if (Number.isInteger(n) && n >= 1 && n <= linked.length) return this.showManageDetail(userId, linked[n - 1].username);
    if (this.config.allowMultipleUsernames && n === linked.length + 1) return this.startLink(userId);
    return this.invalid(userId, conv);
  }
  showManageDetail(userId, username, prefix) {
    const lines = [];
    if (prefix) lines.push(prefix);
    lines.push('LOCKET CỦA BẠN', '', `Username: ${username}`, '',
      '1. Thông tin chi tiết',
      '2. Cá nhân hóa trên website',
      '3. Cá nhân hóa trong bot',
      '4. Hướng dẫn cài Gold',
      '5. Hủy liên kết với Zalo này',
      '6. Liên hệ hỗ trợ', '',
      '0. Quay lại');
    const t = lines.join('\n');
    this.setStep(userId, 'manage_detail', { username }, t);
    return [t];
  }
  async onManageDetail(userId, norm, conv) {
    const username = conv.data.username;
    if (!this.linksFor(userId).some((l) => l.username === username)) {
      return this.showMenu(userId, `Username ${username} không còn liên kết với Zalo này. Hãy chọn tài khoản khác hoặc xác minh lại.`);
    }
    switch (norm) {
      case '1': {
        const perm = await this.backend.checkPermission({ zaloUserId: userId, username, action: 'view' });
        if (!perm.allowed) return this.showMenu(userId, `Bạn cần xác minh quyền quản lý username ${username} trước khi tiếp tục.`);
        const acc = await this.backend.getAccount({ username, zaloUserId: userId });
        const lines = ['THÔNG TIN LOCKET', '', `Username: ${acc.username}`,
          `Gói: ${acc.plan ?? 'Chưa có thông tin'}`,
          `Trạng thái Gold: ${acc.active === undefined ? 'Chưa có thông tin' : (acc.active ? 'Đang hoạt động' : 'Chưa hoạt động hoặc đã hết hạn')}`];
        if (acc.expiresAt) {
          lines.push(`Hết hạn Gold: ${formatTimeVN(acc.expiresAt)}`);
          const diff = Date.parse(acc.expiresAt) - this.now();
          lines.push(`Thời gian Gold còn lại: ${Number.isNaN(diff)
            ? 'Chưa có thông tin'
            : diff <= 0 ? 'đã hết hạn' : `còn khoảng ${Math.ceil(diff / 86400000)} ngày`}`);
        }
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
      return this.showMenu(userId, 'Bạn đã đạt số tài khoản được phép liên kết. Hãy chọn tài khoản hiện có hoặc liên hệ hỗ trợ.');
    }
    const t = ['LIÊN KẾT LOCKET ĐÃ CÓ', '',
      'Gửi username Locket bạn muốn quản lý.',
      'Ở bước tiếp theo, bạn sẽ nhập mã truy cập để xác minh.', '',
      'Gõ hủy để dừng.'].join('\n');
    this.setStep(userId, 'link_username', {}, t);
    return [t];
  }
  onLinkUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return ['Username chưa hợp lệ. Vui lòng gửi đúng username Locket, ví dụ ten.cua.ban.', conv.lastPrompt];
    const owner = this.linkOwner(username);
    if (owner?.zaloUserId === userId) return this.showManageDetail(userId, username, `Username ${username} đã nằm trong danh sách Locket của bạn.`);
    if (owner) return this.showMenu(userId, 'Chưa thể liên kết username này. Vui lòng liên hệ hỗ trợ để xác minh quyền quản lý.');
    const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Username: ${username}`, '',
      'Gửi mã truy cập của tài khoản này để tiếp tục.',
      'Không gửi mật khẩu Locket hoặc mã OTP.', '',
      'Gõ hủy để dừng.'].join('\n');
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
      return this.showMenu(userId, 'Chưa thể liên kết username này. Vui lòng liên hệ hỗ trợ để xác minh quyền quản lý.');
    }
    const result = await this.verifyCodeRateLimited(userId, username, String(text).trim());
    if (!result.ok) {
      if (result.unavailable) {
        return this.showMenu(userId, 'Chưa kiểm tra được mã lúc này. Bạn thử lại sau; tài khoản chưa được liên kết.');
      }
      return this.showMenu(userId, result.locked
        ? 'Bạn đã thử mã nhiều lần. Vui lòng chờ trước khi thử lại hoặc liên hệ hỗ trợ.'
        : 'Mã truy cập chưa đúng. Kiểm tra và nhập lại, hoặc liên hệ hỗ trợ nếu bạn không còn mã.');
    }
    this.linkUsername(userId, username, 'access-code');
    return this.showManageDetail(userId, username, `Đã liên kết username ${username}. Bạn có thể mở Locket của tôi để quản lý.`);
  }
  startUnlink(userId, username) {
    const link = this.linksFor(userId).find((l) => l.username === username);
    const last = Date.parse(link?.lastVerifiedAt ?? 0);
    if (this.now() - last > this.config.sensitiveReverifyMs) {
      const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Username: ${username}`, '',
        'Gửi lại mã truy cập của tài khoản này để xác minh trước khi hủy liên kết.',
        'Không gửi mật khẩu Locket hoặc mã OTP.', '',
        'Gõ hủy để dừng.'].join('\n');
      this.setStep(userId, 'unlink_code', { username }, t);
      return [t];
    }
    const t = ['XÁC NHẬN HỦY LIÊN KẾT', '', `Username: ${username}`, '',
      'Zalo này sẽ không còn quyền quản lý tài khoản trên bot.',
      'Locket, đơn hàng và quyền lợi đã có vẫn được giữ nguyên.', '',
      '1. Xác nhận hủy liên kết', '0. Quay lại'].join('\n');
    this.setStep(userId, 'unlink_confirm', { username }, t);
    return [t];
  }
  doUnlink(userId, username) {
    this.store.delete('links', `${userId}:${username}`);
    this.audit('link.removed', userId, username);
    return this.showMenu(userId, `Đã hủy liên kết username ${username} với Zalo này. Dữ liệu và quyền lợi Locket vẫn được giữ nguyên.`);
  }
  onUnlinkConfirm(userId, norm, conv) {
    if (norm === '1') return this.doUnlink(userId, conv.data.username);
    if (norm === '0') return this.showManageDetail(userId, conv.data.username);
    return this.invalid(userId, conv);
  }
  async onUnlinkCode(userId, text, conv) {
    const result = await this.verifyCodeRateLimited(userId, conv.data.username, String(text).trim());
    if (!result.ok) return this.showMenu(userId, 'Chưa hủy liên kết vì mã xác minh chưa đúng.');
    return this.doUnlink(userId, conv.data.username);
  }

  // ---------- orders / support ----------
  showOrders(userId) {
    const orders = this.orders.forUser(userId);
    if (!orders.length) {
      const t = ['ĐƠN HÀNG CỦA TÔI', '',
        'Chưa có đơn nào hiển thị cho tài khoản Zalo này.', '',
        '1. Dùng thử Gold 24 giờ',
        '2. Hỗ trợ tìm đơn đã mua', '',
        '0. Về menu chính'].join('\n');
      this.setStep(userId, 'orders_empty', {}, t);
      return [t];
    }
    const lines = ['ĐƠN HÀNG CỦA TÔI', ''];
    orders.slice(0, 10).forEach((o, i) => {
      lines.push(`${i + 1}. ${o.code ?? o.id} — ${ORDER_STATUS_LABELS[o.status] ?? 'Chưa xác định'}`,
        `Username: ${o.username}`,
        `Tạo lúc: ${formatTimeVN(o.createdAt)}`, '');
    });
    lines.push('Chọn số để xem chi tiết.', '0. Quay lại');
    const t = lines.join('\n');
    this.setStep(userId, 'orders', { orderIds: orders.slice(0, 10).map((o) => o.id) }, t);
    return [t];
  }
  onOrdersEmpty(userId, norm, conv) {
    if (norm === '1') return this.startActivation(userId);
    if (norm === '2') return this.startSupport(userId, {});
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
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
    lines.push('CHI TIẾT ĐƠN HÀNG', '',
      `Mã đơn: ${order.code ?? order.id}`,
      `Username: ${order.username}`,
      `Gói: ${order.packageCode === 'trial_24h' ? 'Gold dùng thử 24 giờ' : order.packageCode}`,
      order.price === 0 ? 'Chi phí: không cần chuyển khoản' : `Giá: ${formatVnd(order.price)}`,
      `Trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? 'Chưa xác định'}`,
      `Cập nhật lần cuối: ${formatTimeVN(order.updatedAt)}`,
    );
    if (order.expiresAt) lines.push(`Hết hạn: ${formatTimeVN(order.expiresAt)}`);
    if (order.attempts?.length) {
      lines.push('', 'Lịch sử xử lý:');
      order.attempts.forEach((a) => lines.push(`${formatTimeVN(a.at)} — ${a.action}`));
    }
    lines.push('', '1. Kiểm tra trạng thái mới nhất', '2. Hỗ trợ về đơn này', '', '0. Quay lại danh sách');
    const t = lines.join('\n');
    this.setStep(userId, 'order_detail', { orderId: order.id, username: order.username }, t);
    return [t];
  }
  async onOrderDetail(userId, norm, conv) {
    const order = this.orders.byId(conv.data.orderId);
    if (!order || order.zaloUserId !== userId) return this.showMenu(userId, 'Không tìm thấy đơn trong phạm vi tài khoản của bạn. Kiểm tra lại hoặc liên hệ hỗ trợ.');
    if (norm === '0') return this.showOrders(userId);
    if (norm === '2') return this.startSupport(userId, { username: order.username, orderId: order.id });
    if (norm !== '1') return this.invalid(userId, conv);
    if (['completed', 'failed', 'cancelled', 'expired'].includes(order.status)) {
      const done = { completed: 'đã hoàn tất', failed: 'chưa thành công', cancelled: 'đã hủy', expired: 'đã hết hạn' }[order.status];
      return this.showOrderDetail(userId, order, `Đơn ${order.code ?? order.id} ${done}. Trạng thái đơn hiện chưa thay đổi.`);
    }
    const backendOrder = await this.backend.getOrderStatus({ idempotencyKey: order.idempotencyKey, zaloUserId: userId }).catch(() => null);
    if (!backendOrder) {
      const review = this.orders.update(order, { status: 'review' });
      return this.showOrderDetail(userId, review, `Đơn ${order.code ?? order.id} đang được kiểm tra kết quả. Bạn chưa cần tạo lại yêu cầu.`);
    }
    const saved = this.saveBackendOrder(order, backendOrder);
    if (saved.status === 'completed') return this.reportOrder(userId, saved, null, backendOrder);
    return this.showOrderDetail(userId, saved, `Đã tải trạng thái mới nhất của đơn ${saved.code ?? saved.id}.`);
  }
  startSupport(userId, { username, orderId }) {
    const known = username ?? this.knownUsername(userId);
    const lines = ['HỖ TRỢ LOCKET STUDIO', '',
      'Bạn cần hỗ trợ vấn đề gì?',
      'Gửi mô tả ngắn và username hoặc mã đơn liên quan nếu có.', '',
      'Nếu gửi ảnh lỗi, hãy che mã truy cập và thông tin riêng.',
      'Không gửi mật khẩu, OTP hoặc khóa AI.', '',
      'Bạn cũng có thể nhắn admin:',
      this.config.adminContactUrl, '',
      'Gõ hủy để quay lại.'];
    if (known) lines.splice(2, 0, `Username: ${known}`, '');
    if (orderId) lines.splice(known ? 4 : 2, 0, `Đơn liên quan: ${this.orders.byId(orderId)?.code ?? orderId}`, '');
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
    let delivered = typeof this.backend.createSupport === 'function';
    if (delivered) {
      try {
        await this.backend.createSupport({
          zaloUserId: userId, username: conv.data.username ?? null,
          // Customer schema wants the shop order code (LS…), not the
          // bot-local order id; the HTTP client drops non-matching codes.
          orderCode: conv.data.orderId
            ? (this.orders.byId(conv.data.orderId)?.code ?? null) : null,
          text: String(text).slice(0, 1000),
        });
      } catch (err) {
        delivered = false;
        this.logger?.warn('Chưa gửi được yêu cầu hỗ trợ lên hệ thống',
          { error: String(err?.code ?? 'UNAVAILABLE') });
      }
    }
    const related = conv.data.orderId
      ? (this.orders.byId(conv.data.orderId)?.code ?? conv.data.orderId)
      : conv.data.username;
    if (!delivered) {
      return this.showMenu(userId, ['CHƯA GỬI ĐƯỢC YÊU CẦU', '',
        'Hệ thống hỗ trợ chưa xác nhận tiếp nhận nội dung của bạn.',
        'Bạn nhắn trực tiếp cho admin tại địa chỉ dưới đây để được hỗ trợ ngay:',
        this.config.adminContactUrl].join('\n'));
    }
    return this.showMenu(userId, ['ĐÃ TIẾP NHẬN YÊU CẦU', '',
      `Mã hỗ trợ: ${id}`,
      ...(related ? [`Tài khoản hoặc đơn liên quan: ${related}`] : []), '',
      'Yêu cầu đã được ghi nhận trên hệ thống.',
      'Bạn có thể bổ sung thông tin nếu cần.'].join('\n'));
  }
}
