// Deterministic conversation engine. No AI decides sensitive API calls:
// every issuance goes through the backend client after an explicit
// confirmation screen, with an idempotency key claimed before any await.
import { normalizeText, formatVnd, formatTimeVN, newId, sleep, canonicalChoice, isHelp } from '../util.mjs';
import { OrderBook, ORDER_STATUS_LABELS, PAID_PACKAGE_NAMES, idempotencyKeyFor } from '../orders/orders.mjs';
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
    if (!linked.length) {
      // First-time customer: at most 4 big plain choices.
      lines.push(
        this.config.greeting || 'Chào bạn! Mình giúp bạn dùng Locket Gold.',
        '',
        'Bạn muốn làm gì? Chỉ cần gõ số rồi gửi.',
        'Ví dụ: muốn dùng thử miễn phí thì gõ 1',
        '',
        `1. ${labels.trial || 'Dùng thử miễn phí 24 giờ'}`,
        `2. ${labels.paid || 'Mua Locket Gold'}`,
        '3. Xem đơn hàng và thông tin của tôi',
        `4. ${labels.support || 'Cần người hỗ trợ'}`,
        '',
        'Đã mua rồi và muốn cài đặt? Gõ: đã mua rồi',
        '',
        'Không hiểu chỗ nào, cứ gõ: trợ giúp',
        'Khởi động lại bot: gửi start. Quay lại menu chính: gửi menu',
      );
      return lines.join('\n');
    }
    // Returning customer: username + status, purchase-only choices.
    // Personalization happens on the website, never in the bot.
    lines.push('Locket của bạn:');
    for (const l of linked) {
      const acc = accounts?.get?.(l.username);
      let detail = '';
      if (acc?.plan) detail += ` — gói ${acc.plan}`;
      if (acc?.expiresAt) {
        const diff = Date.parse(acc.expiresAt) - this.now();
        detail += Number.isNaN(diff) ? '' : diff <= 0
          ? ' — đã hết hạn' : ` — còn khoảng ${Math.ceil(diff / 86400000)} ngày`;
      }
      lines.push(`• ${l.username}${l.username === known ? ' (đang chọn)' : ''}${detail}`);
    }
    lines.push(
      '',
      'Bạn muốn làm gì? Chỉ cần gõ số rồi gửi.',
      'Ví dụ: muốn mua thêm Gold thì gõ 1',
      '',
      '1. Mua thêm hoặc gia hạn Gold',
      '2. Xem đơn hàng và thông tin của tôi',
      '3. Cài khóa AI (để dùng tính năng AI)',
      `4. ${labels.support || 'Cần người hỗ trợ'}`,
      '',
      'Xem lại link cài đặt gõ: dns. Xem lại mã truy cập web gõ: mã truy cập',
      '',
      'Không hiểu chỗ nào, cứ gõ: trợ giúp',
      'Khởi động lại bot: gửi start. Quay lại menu chính: gửi menu',
    );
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
      'Bạn muốn mua gói nào? Gõ số của gói đó nhé:',
      `1. Mua gói ${this.config.packageNames.year}`,
      `2. Mua gói ${this.config.packageNames.lifetime}`,
      '3. Dùng thử Gold 24 giờ', '',
      'Gửi menu để quay lại menu chính',
    ].join('\n');
  }
  contactText(packageKey, username = null) {
    const template = username
      ? `Chào admin, mình muốn mua gói ${this.config.packageNames[packageKey]} Locket Gold cho tên Locket ${username}.`
      : `Chào admin, mình muốn mua gói ${this.config.packageNames[packageKey]} Locket Gold.`;
    return [
      'LIÊN HỆ MUA GOLD', '',
      `Gói bạn chọn: gói ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`,
      `Tên Locket của bạn: ${username ?? 'Chưa quyết định'}`, '',
      'Bạn nhắn admin tại đây để mua:',
      this.config.adminContactUrl, '',
      'Lời nhắn mẫu, bạn sao chép rồi gửi:',
      `“${template}”`, '',
      '1. Mua cho tên Locket khác',
      'Gửi menu để quay lại menu chính',
    ].join('\n');
  }
  /** Paid package chosen: pick which username it is for (linked list,
   *  type another, or not decided yet) so the admin template names the
   *  right username. Never creates an order or charges anything. */
  showPriceUsername(userId, packageKey) {
    const linked = this.linksFor(userId).map((l) => l.username);
    const lines = [
      'MUA GOLD — CHỌN TÊN LOCKET', '',
      `Gói bạn chọn: gói ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`, '',
      'Bạn muốn mua gói này cho tên Locket nào?', '',
    ];
    linked.forEach((u, i) => lines.push(`${i + 1}. ${u}`));
    lines.push(`${linked.length + 1}. Nhập tên Locket khác`,
      `${linked.length + 2}. Chưa quyết định tên Locket`, '',
      'Gửi menu để quay lại menu chính');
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
    if (norm === 'duyet') return this.showMenu(zaloUserId, 'Lệnh này chưa dùng được ở bước hiện tại. Bạn chọn một mục bên dưới nhé.');
    // "Trợ giúp" / "không hiểu" works on every screen (management handler
    // answers it too when its session is active; see handler.handle).
    if (isHelp(norm) && !this.management?.sessionInfo?.(zaloUserId)) {
      return this.helpText(zaloUserId);
    }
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
      return this.showMenu(zaloUserId, 'Phiên thao tác đã hết hạn. Bạn gửi start để khởi động lại bot, hoặc gửi menu để quay lại menu chính. Đơn đã tạo và dữ liệu đã lưu vẫn được giữ nguyên.');
    }

    if (['menu', 'bat dau', 'start', 'trang chu', 'home'].includes(norm)) return this.showMenu(zaloUserId);
    const NAV_STEPS = ['menu', 'price', 'price_contact', 'paid_payment', 'post_activation', 'orders', 'orders_empty', 'orders_info', 'manage', 'manage_detail'];
    if (NAV_STEPS.includes(conv?.step ?? 'menu')) {
      const groupByKeyword = GROUP_KEYWORDS;
      if (['dung thu', 'kich hoat', 'trial'].includes(norm)) return this.startActivation(zaloUserId);
      if (['quan ly', 'locket cua toi', 'thong tin cua toi'].includes(norm)) return this.startManagement(zaloUserId);
      if (['da mua roi', 'lien ket', 'cai dat'].includes(norm)) return this.startLink(zaloUserId);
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
    if (['da chuyen khoan', 'chuyen khoan roi', 'da thanh toan', 'thanh toan roi'].includes(norm)
      && !['support_text', 'link_code', 'unlink_code'].includes(conv?.step ?? 'menu')) {
      const open = this.orders.forUser(zaloUserId)
        .find((o) => ['awaiting_payment', 'awaiting_confirmation'].includes(o.status));
      if (open) return this.claimPaid(zaloUserId, open);
      return this.showMenu(zaloUserId, 'Mình chưa thấy đơn nào đang chờ thanh toán của bạn. Bạn gõ giá để xem gói và đặt mua nhé.');
    }
    if (norm === 'huy') {
      return this.showMenu(zaloUserId, 'Đã dừng thao tác. Chưa có thay đổi mới nào được lưu.');
    }
    if (norm === 'quay lai') return this.goBack(zaloUserId);

    const step = conv?.step ?? 'menu';
    // Forgiving input on choice screens: "số 1", "một", "đồng ý", "ok",
    // "ừ" pick 1; "không" goes back. Free-text steps are never rewritten.
    const TEXT_STEPS = ['activation_username', 'price_username_input', 'paid_username_input',
      'link_username', 'link_code', 'unlink_code', 'support_text', 'guide_error'];
    const choiceNorm = TEXT_STEPS.includes(step) ? norm : canonicalChoice(norm);
    if (PRICE_KEYWORDS.test(norm) && ['menu', 'price', 'paid_payment', 'post_activation', 'orders', 'orders_empty', 'manage', 'manage_detail'].includes(step)) {
      const t = this.priceText();
      this.setStep(zaloUserId, 'price', {}, t);
      return [t];
    }

    switch (step) {
      case 'menu': return this.onMenu(zaloUserId, choiceNorm, text);
      case 'price': return this.onPrice(zaloUserId, choiceNorm);
      case 'price_username': return this.onPriceUsername(zaloUserId, choiceNorm, conv);
      case 'price_username_input': return this.onPriceUsernameInput(zaloUserId, text, conv);
      case 'price_contact': return this.onPriceContact(zaloUserId, choiceNorm, conv);
      case 'paid_username': return this.onPaidUsername(zaloUserId, choiceNorm, conv);
      case 'paid_username_input': return this.onPaidUsernameInput(zaloUserId, text, conv);
      case 'paid_confirm': return this.onPaidConfirm(zaloUserId, choiceNorm, conv);
      case 'paid_payment': return this.onPaidPayment(zaloUserId, choiceNorm, conv);
      case 'activation_choose': return this.onActivationChoose(zaloUserId, choiceNorm, conv);
      case 'activation_username': return this.onActivationUsername(zaloUserId, text, conv);
      case 'activation_owned': return this.onActivationOwned(zaloUserId, choiceNorm, conv);
      case 'activation_confirm': return this.onActivationConfirm(zaloUserId, choiceNorm, conv);
      case 'post_activation': return this.onPostActivation(zaloUserId, choiceNorm, conv);
      case 'guide_device': return this.onGuideDevice(zaloUserId, choiceNorm, conv);
      case 'guide': return this.onGuide(zaloUserId, norm, conv);
      case 'guide_all': return this.onGuideAll(zaloUserId, choiceNorm, conv);
      case 'guide_error': return this.onGuideError(zaloUserId, text, conv);
      case 'manage': return this.onManage(zaloUserId, choiceNorm, conv);
      case 'manage_detail': return this.onManageDetail(zaloUserId, choiceNorm, conv);
      case 'link_username': return this.onLinkUsername(zaloUserId, text, conv);
      case 'link_code': return this.onLinkCode(zaloUserId, text, conv);
      case 'unlink_confirm': return this.onUnlinkConfirm(zaloUserId, choiceNorm, conv);
      case 'unlink_code': return this.onUnlinkCode(zaloUserId, text, conv);
      case 'personalize_choice': return this.onPersonalizeChoice(zaloUserId, choiceNorm, conv);
      case 'personalize_group': return this.onPersonalizeGroup(zaloUserId, choiceNorm, conv);
      case 'personalize_option': return this.onPersonalizeOption(zaloUserId, choiceNorm, conv);
      case 'orders_info': return this.onOrdersInfo(zaloUserId, choiceNorm, conv);
      case 'orders': return this.onOrders(zaloUserId, choiceNorm, conv);
      case 'orders_empty': return this.onOrdersEmpty(zaloUserId, choiceNorm, conv);
      case 'order_detail': return this.onOrderDetail(zaloUserId, choiceNorm, conv);
      case 'support_text': return this.onSupportText(zaloUserId, text, conv);
      default: return this.showMenu(zaloUserId);
    }
  }

  invalid(userId, conv) {
    return ['Chưa sao đâu, mình chưa hiểu ý bạn. Bạn gõ số của mục bạn muốn chọn rồi gửi nhé. Ví dụ: gõ 1. Không hiểu thì gõ: trợ giúp. Muốn bắt đầu lại, bạn gửi: start. Quay lại menu chính, bạn gửi: menu',
      conv?.lastPrompt || this.menuText(userId)];
  }

  /** "Trợ giúp" / "không hiểu" anywhere: explain the current screen in
   *  simpler words, re-show it, and offer a human. Never changes state. */
  helpText(userId) {
    const conv = this.conv(userId);
    const step = conv?.step ?? 'menu';
    const explain = {
      menu: 'Đây là menu chính. Bạn chỉ cần gõ một số rồi gửi, ví dụ gõ 1 là chọn mục đầu tiên.',
      price: 'Đây là bảng giá. Gõ số của gói bạn muốn mua, ví dụ gõ 1 là gói 1 năm. Bot sẽ tạo đơn và gửi cách thanh toán.',
      paid_username: 'Bot đang hỏi bạn mua Gold cho tên Locket nào. Gõ số của tên đúng, ví dụ gõ 1.',
      paid_username_input: 'Bot đang chờ bạn gửi tên Locket của bạn, ví dụ: hina.locket. Chưa quyết định thì gõ: chưa',
      paid_confirm: 'Bot đang chờ bạn xác nhận đặt hàng. Gõ 1 hoặc gõ đồng ý là tạo đơn, chưa phải chuyển tiền ngay.',
      paid_payment: 'Đây là thông tin thanh toán của đơn. Bạn bấm link thanh toán hoặc chuyển khoản đúng số tiền và nội dung mã đơn. Chuyển xong gõ: đã chuyển khoản',
      price_username: 'Bot đang hỏi bạn mua Gold cho tên Locket nào. Gõ số của tên đúng, ví dụ gõ 1.',
      price_username_input: 'Bot đang chờ bạn gửi tên Locket của bạn, ví dụ: hina.locket. Chưa biết thì gõ: chưa',
      price_contact: 'Đây là cách liên hệ admin để mua. Bạn bấm vào link Zalo của admin và gửi lời nhắn mẫu ở trên.',
      activation_choose: 'Bot đang hỏi bạn muốn dùng thử cho tên Locket nào. Gõ số của tên đúng, ví dụ gõ 1.',
      activation_username: 'Bot đang chờ bạn gửi tên Locket của bạn. Tên Locket là tên bạn dùng để đăng nhập Locket, ví dụ: hina.locket',
      activation_owned: 'Tên Locket này cần xác minh là của bạn. Gõ 1 để nhập mã truy cập web admin đã gửi cho bạn, hoặc gõ 2 để nhờ người hỗ trợ.',
      activation_confirm: 'Bot đang chờ bạn xác nhận. Gõ 1 hoặc gõ đồng ý là bắt đầu dùng thử miễn phí.',
      post_activation: 'Bạn đã kích hoạt xong. Bot vừa gửi link cài đặt và mã truy cập web. Gõ 1 để cài khóa AI, gõ 2 để xem hướng dẫn cài Gold từng bước.',
      guide: 'Đây là hướng dẫn cài đặt từng bước. Làm xong bước này thì gõ: tiếp. Không làm được thì gõ: không làm được',
      guide_error: 'Bạn cứ mô tả chỗ bạn đang vướng, admin sẽ hỗ trợ bạn.',
      guide_all: 'Bạn đã đi hết các bước cài đặt. Gõ 1 nếu đã thấy Gold, gõ 2 nếu chưa thấy để nhờ người hỗ trợ.',
      manage: 'Đây là danh sách Locket của bạn. Gõ số của tên bạn muốn mở, ví dụ gõ 1.',
      manage_detail: 'Đây là Locket của bạn. Gõ số của việc bạn muốn làm, ví dụ gõ 1.',
      link_username: 'Bot đang chờ bạn gửi tên Locket của bạn, ví dụ: hina.locket',
      link_code: 'Bot đang chờ mã truy cập web admin đã gửi cho bạn. Bạn sao chép mã đó rồi gửi vào đây. Không gửi mật khẩu Locket nhé.',
      unlink_confirm: 'Bot đang chờ bạn xác nhận. Gõ 1 là đồng ý hủy liên kết. Không muốn hủy thì gửi menu để quay lại menu chính.',
      unlink_code: 'Bot đang chờ mã truy cập web admin đã gửi cho bạn để xác minh trước khi hủy liên kết.',
      orders: 'Đây là đơn hàng của bạn. Gõ số của đơn bạn muốn xem, ví dụ gõ 1.',
      orders_empty: 'Bạn chưa có đơn nào ở đây. Gõ 1 để dùng thử miễn phí, gõ 2 để nhờ người hỗ trợ tìm đơn.',
      order_detail: 'Đây là chi tiết đơn của bạn. Gõ 1 để kiểm tra trạng thái mới nhất.',
      support_text: 'Bạn cứ viết vấn đề của bạn rồi gửi, admin sẽ đọc và hỗ trợ bạn.',
    }[step] ?? 'Bạn chỉ cần gõ số của mục bạn muốn chọn rồi gửi. Ví dụ: gõ 1';
    return [
      'Đừng lo, mình giải thích chậm lại nhé.',
      '',
      explain,
      '',
      'Muốn bắt đầu lại, bạn gửi: start. Quay lại menu chính, bạn gửi: menu.',
      'Vẫn chưa hiểu? Gõ: hỗ trợ — sẽ có người thật giúp bạn.',
      conv?.lastPrompt || this.menuText(userId),
    ];
  }
  goBack(userId) {
    const step = this.conv(userId)?.step;
    if (['price_username', 'price_username_input', 'price_contact',
      'paid_username', 'paid_username_input', 'paid_confirm'].includes(step)) {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    if (['activation_confirm', 'activation_owned'].includes(step)) return this.startActivation(userId);
    if (['guide', 'guide_all', 'guide_device', 'guide_error', 'personalize_choice', 'personalize_group', 'personalize_option', 'unlink_confirm'].includes(step)) {
      const username = this.knownUsername(userId);
      if (username) return this.showManageDetail(userId, username);
    }
    if (step === 'order_detail') return this.showOrders(userId);
    return this.showMenu(userId);
  }

  // ---------- menu / price ----------
  async onMenu(userId, norm) {
    const linked = this.linksFor(userId).length > 0;
    if (!linked) {
      switch (norm) {
        case '1': return this.startActivation(userId);
        case '2': { const t = this.priceText(); this.setStep(userId, 'price', {}, t); return [t]; }
        case '3': return this.showOrdersInfo(userId);
        case '4': return this.startSupport(userId, {});
        default: return this.invalid(userId, this.conv(userId));
      }
    }
    switch (norm) {
      case '1': { const t = this.priceText(); this.setStep(userId, 'price', {}, t); return [t]; }
      case '2': return this.showOrdersInfo(userId);
      case '3': {
        const username = this.knownUsername(userId);
        if (username && this.management?.startAt) {
          this.syncManagementOwners?.(userId);
          return this.management.startAt(userId, username, 'ai');
        }
        return this.startManagement(userId);
      }
      case '4': return this.startSupport(userId, {});
      default: return this.invalid(userId, this.conv(userId));
    }
  }
  /** "Xem đơn hàng và thông tin của tôi": orders + account info hub.
   *  Unlinked customers can link a purchased Locket by access code. */
  showOrdersInfo(userId) {
    if (!this.linksFor(userId).length) {
      const t = ['ĐƠN HÀNG VÀ THÔNG TIN CỦA TÔI', '',
        'Zalo này chưa liên kết Locket nào nên chưa có đơn để xem.', '',
        '1. Tôi đã mua rồi, liên kết bằng mã truy cập',
        '2. Dùng thử Gold 24 giờ',
        '3. Hỗ trợ tìm đơn đã mua', '',
        'Gửi menu để quay lại menu chính'].join('\n');
      this.setStep(userId, 'orders_info', {}, t);
      return [t];
    }
    const username = this.knownUsername(userId);
    const t = ['ĐƠN HÀNG VÀ THÔNG TIN CỦA TÔI', '',
      `Tên Locket của bạn: ${username}`, '',
      '1. Đơn hàng của tôi',
      '2. Xem hạn dùng và thông tin',
      '3. Xem lại link cài đặt (hồ sơ cài Gold)',
      '4. Xem lại mã truy cập web',
      '5. Hướng dẫn cài Gold', '',
      'Gửi menu để quay lại menu chính'].join('\n');
    this.setStep(userId, 'orders_info', { username }, t);
    return [t];
  }
  async onOrdersInfo(userId, norm, conv) {
    if (norm === '0') return this.showMenu(userId);
    if (!this.linksFor(userId).length) {
      if (norm === '1') return this.startLink(userId);
      if (norm === '2') return this.startActivation(userId);
      if (norm === '3') return this.startSupport(userId, {});
      return this.invalid(userId, conv);
    }
    const username = conv.data.username ?? this.knownUsername(userId);
    const group = { 2: 'account', 3: 'dns', 4: 'access-code', 5: 'guide' }[norm];
    if (norm === '1') return this.showOrders(userId);
    if (group && this.management?.startAt) {
      this.syncManagementOwners?.(userId);
      return this.management.startAt(userId, username, group);
    }
    if (group) return this.startManagement(userId);
    return this.invalid(userId, conv);
  }
  async onPrice(userId, norm) {
    if (norm === '1' || norm === '2') {
      const key = norm === '1' ? 'year' : 'lifetime';
      const known = this.knownUsername(userId);
      if (known) return this.showPaidConfirm(userId, key, known);
      const linked = this.linksFor(userId).map((l) => l.username);
      if (linked.length) return this.showPaidUsername(userId, key, linked);
      return this.showPaidUsernameInput(userId, key);
    }
    if (norm === '3') return this.startActivation(userId);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, this.conv(userId));
  }
  showPaidUsername(userId, packageKey, usernames) {
    const lines = [
      'MUA GOLD — CHỌN TÊN LOCKET', '',
      `Gói bạn chọn: gói ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`, '',
      'Bạn muốn mua gói này cho tên Locket nào? Gõ số của tên đúng nhé.', '',
    ];
    usernames.forEach((u, i) => lines.push(`${i + 1}. ${u}`));
    lines.push(`${usernames.length + 1}. Nhập tên Locket khác`, '', 'Gửi menu để quay lại menu chính');
    const t = lines.join('\n');
    this.setStep(userId, 'paid_username', { packageKey, usernames }, t);
    return [t];
  }
  onPaidUsername(userId, norm, conv) {
    const { packageKey, usernames } = conv.data;
    if (norm === '0') {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    const n = Number(norm);
    if (Number.isInteger(n) && n >= 1 && n <= usernames.length) {
      return this.showPaidConfirm(userId, packageKey, usernames[n - 1]);
    }
    if (n === usernames.length + 1) return this.showPaidUsernameInput(userId, packageKey);
    return this.invalid(userId, conv);
  }
  showPaidUsernameInput(userId, packageKey) {
    const t = ['MUA GOLD — NHẬP TÊN LOCKET', '',
      `Gói bạn chọn: gói ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`, '',
      'Bạn muốn mua gói này cho tên Locket nào? Gửi tên đó nhé.',
      'Tên Locket là tên bạn dùng để đăng nhập Locket. Ví dụ: hina.locket', '',
      'Chỉ gửi tên Locket thôi, không gửi mật khẩu nhé.',
      'Chưa quyết định thì gõ: chưa', '',
      'Gửi menu để quay lại menu chính'].join('\n');
    this.setStep(userId, 'paid_username_input', { packageKey }, t);
    return [t];
  }
  onPaidUsernameInput(userId, text, conv) {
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
      return ['Tên Locket này mình chưa đọc được. Tên Locket thường giống ví dụ này: hina.locket — chỉ gồm chữ thường, số, dấu chấm hoặc gạch dưới. Bạn kiểm tra rồi gửi lại nhé.', conv.lastPrompt];
    }
    return this.showPaidConfirm(userId, conv.data.packageKey, username);
  }
  showPaidConfirm(userId, packageKey, username) {
    const t = [
      'KIỂM TRA TRƯỚC KHI ĐẶT HÀNG', '',
      `Gói: gói ${this.config.packageNames[packageKey]}`,
      `Giá: ${formatVnd(this.config.prices[packageKey])}`,
      `Tên Locket của bạn: ${username}`, '',
      'Bạn xác nhận xong, bot tạo đơn và gửi cách thanh toán.',
      'Gold chỉ kích hoạt sau khi hệ thống xác nhận đã nhận tiền.', '',
      'Gõ 1 hoặc gõ đồng ý để đặt hàng',
      'Gửi menu để quay lại menu chính',
    ].join('\n');
    this.setStep(userId, 'paid_confirm', { packageKey, username }, t);
    return [t];
  }
  async onPaidConfirm(userId, norm, conv) {
    if (norm === '0') {
      const t = this.priceText();
      this.setStep(userId, 'price', {}, t);
      return [t];
    }
    if (norm !== '1' && norm !== 'xac nhan') return this.invalid(userId, conv);
    const { packageKey, username } = conv.data;
    // Stable key: repeat confirms / retries return the same open order.
    const idempotencyKey = idempotencyKeyFor({
      zaloUserId: userId, username, packageCode: packageKey, clientRequestId: 'paid-order',
    });
    let backendOrder;
    try {
      backendOrder = await this.backend.createPaidOrder({
        idempotencyKey, zaloUserId: userId, username, packageKey, source: 'zalo',
      });
    } catch (err) {
      if (['FORBIDDEN', 'INVALID_INPUT', 'NOT_ELIGIBLE'].includes(err.code)) {
        return this.showMenu(userId, err.message
          ?? 'Chưa tạo được đơn cho tên Locket này. Bạn kiểm tra lại hoặc liên hệ hỗ trợ nhé.');
      }
      // Paid ordering not ready server-side (pre-migration / outage):
      // fall back to the contact-admin flow, never invent payment info.
      this.logger?.warn('Tạo đơn trả phí chưa được, chuyển liên hệ admin',
        { error: String(err?.code ?? 'UNAVAILABLE') });
      const frames = this.showPriceContact(userId, packageKey, username);
      return ['Đặt hàng tự động đang được cập nhật. Bạn nhắn admin theo hướng dẫn dưới đây để mua nhé.', ...frames];
    }
    const { order } = this.orders.claim({
      id: newId('ord'), code: backendOrder.code, idempotencyKey,
      clientRequestId: 'paid-order', source: 'zalo', zaloUserId: userId, username,
      packageCode: packageKey, price: backendOrder.price ?? this.config.prices[packageKey],
      status: backendOrder.status, claimed: !!backendOrder.claimed,
      backendOrderId: backendOrder.id, expiresAt: backendOrder.expiresAt ?? null,
      attempts: [], createdAt: backendOrder.createdAt ?? new Date(this.now()).toISOString(),
      updatedAt: new Date(this.now()).toISOString(),
    });
    const saved = this.saveBackendOrder(order, backendOrder);
    this.audit('paid.order.created', userId, username);
    if (['completed','paid_24h_pending_upgrade'].includes(saved.status)) return this.reportOrder(userId, saved, null, backendOrder);
    return this.showPaidPayment(userId, saved, backendOrder.payment);
  }
  paymentConfigured() {
    const p = this.config.payment ?? {};
    return !!(p.bankName && p.accountNumber && p.accountHolder);
  }
  showPaidPayment(userId, order, payment = null) {
    const amount = payment?.amount ?? order.price;
    const lines = [
      'ĐƠN ĐÃ TẠO — THANH TOÁN', '',
      `Mã đơn: ${order.code ?? order.id}`,
      `Gói: ${PAID_PACKAGE_NAMES[order.packageCode] ?? order.packageCode}`,
      `Tên Locket của bạn: ${order.username}`,
      `Số tiền: ${formatVnd(amount)}`, '',
    ];
    if (payment?.checkoutUrl) {
      lines.push(
        'Cách nhanh nhất: bấm link này, quét mã QR chuyển khoản là xong:',
        payment.checkoutUrl, '',
      );
    }
    if (this.paymentConfigured()) {
      const p = this.config.payment;
      lines.push(
        payment?.checkoutUrl ? 'Hoặc chuyển khoản thủ công:' : 'Bạn chuyển khoản theo thông tin này nhé:',
        `Ngân hàng: ${p.bankName}`,
        `Số tài khoản: ${p.accountNumber}`,
        `Chủ tài khoản: ${p.accountHolder}`,
        `Nội dung chuyển khoản: ${order.code}`,
        ...(p.note ? [p.note] : []), '',
      );
    } else if (!payment?.checkoutUrl) {
      lines.push(
        'Bạn nhắn admin kèm mã đơn ở trên để được gửi thông tin chuyển khoản:',
        this.config.adminContactUrl, '',
      );
    }
    lines.push(
      'Chuyển khoản xong hệ thống tự kiểm tra trong vài phút, bạn không cần gửi ảnh biên lai.',
      'Gold kích hoạt xong bot sẽ báo ngay tại đây.', '',
      '1. Tôi đã chuyển khoản',
      '2. Kiểm tra trạng thái đơn',
      'Gửi menu để quay lại menu chính',
    );
    const t = lines.join('\n');
    this.setStep(userId, 'paid_payment',
      { orderId: order.id, username: order.username, payment }, t);
    return [t];
  }
  async onPaidPayment(userId, norm, conv) {
    const order = this.orders.byId(conv.data.orderId);
    if (!order || order.zaloUserId !== userId) return this.showOrders(userId);
    if (norm === '1') return this.claimPaid(userId, order);
    if (norm === '2') return this.refreshPaidOrder(userId, order);
    if (norm === '0') return this.showMenu(userId);
    return this.invalid(userId, conv);
  }
  /** "Đã chuyển khoản": mark claimed server-side, owner gets notified.
   *  Activation still waits for SePay/owner confirmation. */
  async claimPaid(userId, order) {
    let backendOrder;
    try {
      backendOrder = await this.backend.markPaid({ zaloUserId: userId, orderCode: order.code });
    } catch (err) {
      this.logger?.warn('Báo đã chuyển khoản chưa được', { error: String(err?.code ?? 'UNAVAILABLE') });
      return this.showMenu(userId,
        `Chưa báo được cho hệ thống lúc này. Đơn ${order.code} vẫn được giữ nguyên, bạn thử lại sau ít phút hoặc nhắn admin nhé: ${this.config.adminContactUrl}`);
    }
    const saved = this.saveBackendOrder(order, backendOrder);
    if (['completed','paid_24h_pending_upgrade'].includes(saved.status)) return this.reportOrder(userId, saved, null, backendOrder);
    if (saved.status === 'cancelled') {
      return this.showMenu(userId, `Đơn ${saved.code} đã bị hủy. Nếu bạn đã chuyển khoản, nhắn admin để được kiểm tra nhé: ${this.config.adminContactUrl}`);
    }
    return this.showMenu(userId, [
      'ĐÃ GHI NHẬN BẠN BÁO CHUYỂN KHOẢN', '',
      `Mã đơn: ${saved.code}`,
      `Trạng thái: ${ORDER_STATUS_LABELS[saved.status] ?? 'Đang chờ admin xác nhận'}`, '',
      'Hệ thống tự kiểm tra chuyển khoản trong vài phút. Gold kích hoạt xong bot báo ngay tại đây.',
      'Bạn không cần chuyển lại và không cần gửi ảnh biên lai.',
    ].join('\n'));
  }
  async refreshPaidOrder(userId, order) {
    const backendOrder = await this.backend.getOrderStatus({
      idempotencyKey: order.idempotencyKey, orderId: order.code, zaloUserId: userId,
    }).catch(() => null);
    if (!backendOrder) {
      return this.showMenu(userId, `Chưa kiểm tra được đơn ${order.code} lúc này. Bạn thử lại sau ít phút nhé; đơn vẫn được giữ nguyên.`);
    }
    const saved = this.saveBackendOrder(order, backendOrder);
    if (['completed','paid_24h_pending_upgrade'].includes(saved.status)) return this.reportOrder(userId, saved, null, backendOrder);
    return this.showOrderDetail(userId, saved,
      `Đã tải trạng thái mới nhất của đơn ${saved.code}.`);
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
      const t = ['MUA GOLD — NHẬP TÊN LOCKET', '',
        `Gói bạn chọn: gói ${this.config.packageNames[packageKey]}`, '',
        'Bạn muốn mua gói này cho tên Locket nào? Gửi tên đó nhé.',
        'Ví dụ: hina.locket', '',
        'Chỉ gửi tên Locket thôi, không gửi mật khẩu nhé.', '',
        'Gửi menu để quay lại menu chính.'].join('\n');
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
      return ['Tên Locket này mình chưa đọc được. Tên Locket thường giống ví dụ này: hina.locket — chỉ gồm chữ thường, số, dấu chấm hoặc gạch dưới. Bạn kiểm tra rồi gửi lại nhé.', conv.lastPrompt];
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
      '',
      ...(offer.conditions?.length ? offer.conditions : (this.config.trialConditions ?? [])),
      '',
    ];
    const linked = this.linksFor(userId);
    if (linked.length === 1) {
      return this.prepareConfirmation(userId, linked[0].username, offer);
    }
    if (linked.length) {
      const lines = [...intro, 'Bạn muốn kích hoạt cho tên Locket nào?', ''];
      linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
      lines.push(`${linked.length + 1}. Dùng tên Locket khác`, '', 'Gửi menu để quay lại menu chính');
      const t = lines.join('\n');
      this.setStep(userId, 'activation_choose', { offer }, t);
      return [t];
    }
    const t = [...intro,
      'BẠN GỬI TÊN LOCKET CỦA BẠN NHÉ', '',
      'Tên Locket là tên bạn dùng để đăng nhập Locket.',
      'Ví dụ: hina.locket', '',
      'Bạn chỉ cần gõ đúng tên đó rồi gửi. Không gửi mật khẩu nhé.', '',
      'Không hiểu thì gõ: trợ giúp. Quay lại menu chính thì gửi: menu',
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
      const t = ['BẠN GỬI TÊN LOCKET CỦA BẠN NHÉ', '',
        'Tên Locket là tên bạn dùng để đăng nhập Locket.',
        'Ví dụ: hina.locket', '',
        'Bạn chỉ cần gõ đúng tên đó rồi gửi. Không gửi mật khẩu nhé.', '',
        'Không hiểu thì gõ: trợ giúp. Quay lại menu chính thì gửi: menu'].join('\n');
      this.setStep(userId, 'activation_username', { offer: conv.data.offer }, t);
      return [t];
    }
    return this.invalid(userId, conv);
  }
  async onActivationUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      return ['Tên Locket này mình chưa đọc được. Tên Locket thường giống ví dụ này: hina.locket — chỉ gồm chữ thường, số, dấu chấm hoặc gạch dưới. Bạn kiểm tra rồi gửi lại nhé.', conv.lastPrompt];
    }
    return this.prepareConfirmation(userId, username, conv.data.offer);
  }
  async prepareConfirmation(userId, username, offer) {
    const check = await this.backend.checkUsername({ username, zaloUserId: userId });
    if (!check.formatValid) return this.showMenu(userId, 'Tên Locket chưa hợp lệ. Bạn gửi đúng tên Locket nhé, ví dụ: hina.locket.');
    const owner = this.linkOwner(username);
    if ((check.ownedByOther || (owner && owner.zaloUserId !== userId)) && (!owner || owner.zaloUserId !== userId)) {
      const t = [
        'CẦN XÁC MINH QUYỀN QUẢN LÝ', '',
        `Tên Locket của bạn: ${username}`, '',
        'Cần xác minh quyền quản lý tên Locket này trước khi tiếp tục.', '',
        '1. Liên kết bằng mã truy cập',
        '2. Liên hệ hỗ trợ', '',
        'Gửi menu để quay lại menu chính',
      ].join('\n');
      this.setStep(userId, 'activation_owned', { username, offer }, t);
      return [t];
    }
    if (check.hasPendingOrder || this.orders.hasPendingForUsername(username)) {
      return this.showMenu(userId, `Tên Locket ${username} đã có một yêu cầu đang xử lý. Bạn có thể kiểm tra đơn hiện có; không cần tạo thêm.`);
    }
    if (!check.eligible) {
      return this.showMenu(userId, check.reason ?? `Tên Locket ${username} hiện chưa đủ điều kiện dùng thử 24 giờ. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
    }
    const t = [
      'KIỂM TRA TRƯỚC KHI KÍCH HOẠT', '',
      `Tên Locket của bạn: ${username}`,
      'Gói: Gold dùng thử 24 giờ',
      'Chi phí: miễn phí', '',
      offer.approval === 'manual'
        ? 'Bạn xác nhận xong, yêu cầu sẽ được gửi để xét duyệt.'
        : 'Bạn xác nhận xong, Gold sẽ được kích hoạt ngay cho tên Locket này.', '',
      'Gõ 1 hoặc gõ đồng ý để kích hoạt',
      'Gửi menu để quay lại menu chính',
    ].join('\n');
    this.setStep(userId, 'activation_confirm',
      { username, offer, clientRequestId: newId('req') }, t);
    return [t];
  }
  async onActivationOwned(userId, norm, conv) {
    if (norm === '1') {
      const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Tên Locket của bạn: ${conv.data.username}`, '',
        'Gửi mã truy cập web mà admin đã gửi cho bạn để tiếp tục. Mã này chứng minh Locket này là của bạn.',
        'Không gửi mật khẩu Locket hoặc mã OTP.', '',
        'Gửi menu để quay lại menu chính.'].join('\n');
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
          ?? `Tên Locket ${username} hiện chưa đủ điều kiện dùng thử 24 giờ. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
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
      claimed: backendOrder.claimed ?? local.claimed ?? false,
      price: backendOrder.price ?? local.price,
      expiresAt: backendOrder.expiresAt ?? local.expiresAt ?? null,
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
    if (['completed','paid_24h_pending_upgrade'].includes(order.status)) {
      const isTrial = order.packageCode === 'trial_24h';
      if (isTrial && (!order.expiresAt || Date.parse(order.expiresAt) <= this.now())) {
        const review = this.orders.update(order, { status: 'review' });
        return this.reportOrder(userId, review, prefix);
      }
      if (order.expiresAt && Date.parse(order.expiresAt) <= this.now()) {
        const review = this.orders.update(order, { status: 'review' });
        return this.reportOrder(userId, review, prefix);
      }
      this.linkUsername(userId, order.username, isTrial ? 'trial-order' : 'paid-order');
      this.notifications?.enqueue('activationSuccess', {
        orderCode: order.code, source: 'Zalo', username: order.username,
        packageCode: order.packageCode, amount: order.price, status: 'completed',
      });
      const frames = [];
      if (prefix) frames.push(prefix);
      frames.push([
        'KÍCH HOẠT THÀNH CÔNG', '',
        `Tên Locket của bạn: ${order.username}`,
        `Gói: ${isTrial ? 'Gold 24 giờ' : 'Locket Gold'}`,
        `Mã đơn: ${order.code ?? order.id}`,
        order.expiresAt ? `Hết hạn Gold: ${formatTimeVN(order.expiresAt)}` : 'Hết hạn Gold: đang cập nhật',
        ...(!isTrial && order.status === 'paid_24h_pending_upgrade'
          ? ['', 'Đã nhận thanh toán và Gold đã kích hoạt cho bạn dùng ngay.',
             'Admin sẽ hoàn tất nâng cấp đúng gói bạn đã mua trong thời gian sớm nhất, xong bot sẽ báo tại đây.']
          : []),
        ...(this.config.postActivationMessage
          ? ['', this.config.postActivationMessage] : []),
      ].join('\n'));
      // Delivery info (DNS link + web access code) is stored server-side
      // (sealed shop delivery); the bot keeps only non-secret metadata so
      // re-view keywords can be offered without persisting secrets here.
      this.store.put('deliveries', `${userId}:${order.username}`, {
        zaloUserId: userId, username: order.username,
        orderCode: order.code ?? order.id,
        hasDns: !!(backendOrder?.allowDns && backendOrder.dnsUrl),
        hasAccessCode: !!(backendOrder?.allowAccessCode && backendOrder.accessCode),
        deliveredAt: new Date(this.now()).toISOString(),
      });
      if (backendOrder?.allowDns && backendOrder.dnsUrl) {
        frames.push([
          'HỒ SƠ CÀI GOLD', '',
          `Tên Locket của bạn: ${order.username}`, '',
          'Bạn bấm link này bằng Safari trên iPhone để cài Gold:',
          backendOrder.dnsUrl, '',
          'Cài nhanh: mở link bằng Safari, chọn Cho phép để tải hồ sơ, rồi vào',
          'Cài đặt → hồ sơ đã tải về → Cài đặt. Xong đóng hẳn Locket và mở lại.',
          'Muốn bot hướng dẫn từng bước thì gõ: hướng dẫn', '',
          'Giữ riêng link này, không chia sẻ cho người khác.',
          'Sau này xem lại link, bạn gõ: dns',
        ].join('\n'));
      } else {
        frames.push([
          'HỒ SƠ CÀI GOLD', '',
          `Tên Locket của bạn: ${order.username}`, '',
          'Link cài đặt của bạn đang được hệ thống chuẩn bị.',
          'Bạn gõ: dns để xem lại link, hoặc gõ: hỗ trợ để admin gửi giúp bạn.',
        ].join('\n'));
      }
      if (backendOrder?.allowAccessCode && backendOrder.accessCode) {
        frames.push([
          'MÃ TRUY CẬP WEB CỦA BẠN', '',
          `Tên Locket của bạn: ${order.username}`, '',
          'Mã truy cập web (giữ kỹ nhé):',
          backendOrder.accessCode, '',
          'Bạn lên website này để cá nhân hóa Locket (ghi chú, khung ảnh,',
          'Widget, biểu cảm...):',
          this.config.customerSiteUrl, '',
          'Đăng nhập bằng tên Locket và mã truy cập ở trên.',
          'Sau này xem lại mã, bạn gõ: mã truy cập',
        ].join('\n'));
      } else {
        frames.push([
          'MÃ TRUY CẬP WEB CỦA BẠN', '',
          `Tên Locket của bạn: ${order.username}`, '',
          'Mã truy cập web đang được hệ thống chuẩn bị.',
          'Bạn gõ: mã truy cập để xem lại mã, hoặc gõ: hỗ trợ để admin gửi giúp bạn.', '',
          'Website cá nhân hóa Locket:',
          this.config.customerSiteUrl,
        ].join('\n'));
      }
      const next = [
        'NHỚ CÀI KHÓA AI NHÉ', '',
        'Gold đã kích hoạt xong. Bạn cài thêm khóa AI thì mới dùng được',
        'các tính năng AI của Locket.', '',
        '1. Cài khóa AI ngay tại đây',
        '2. Hướng dẫn cài Gold từng bước',
        '3. Xem lại mã truy cập web',
        '4. Cần người hỗ trợ', '',
        'Gửi menu để quay lại menu chính',
      ].join('\n');
      frames.push(next);
      this.setStep(userId, 'post_activation', { username: order.username, orderId: order.id }, next);
      return frames;
    }
    if (order.status === 'review') {
      lines.push(
        `Yêu cầu cho tên Locket ${order.username} đang được kiểm tra kết quả. Bot chưa gửi lại yêu cầu để tránh kích hoạt trùng. Bạn có thể kiểm tra trạng thái hoặc liên hệ hỗ trợ.`);
    } else if (order.status === 'pending_approval') {
      lines.push(`Yêu cầu cho tên Locket ${order.username} đang chờ duyệt. Bạn có thể theo dõi trong Đơn hàng của tôi.`);
    } else if (['awaiting_payment', 'awaiting_confirmation', 'activating'].includes(order.status)) {
      lines.push(
        `Đơn ${order.code ?? order.id} — ${ORDER_STATUS_LABELS[order.status]}.`,
        'Hệ thống tự kiểm tra chuyển khoản trong vài phút. Gold kích hoạt xong bot báo ngay tại đây.');
    } else if (['pending', 'processing'].includes(order.status)) {
      lines.push(
        'ĐANG KÍCH HOẠT', '',
        `Tên Locket của bạn: ${order.username}`,
        `Mã đơn: ${order.code ?? order.id}`, '',
        'Yêu cầu đã được ghi nhận. Bạn không cần gửi lại.',
        'Bạn có thể mở Đơn hàng của tôi để kiểm tra kết quả.');
    } else if (order.status === 'expired') {
      lines.push(`Gói của tên Locket ${order.username} đã hết hạn. Bạn có thể liên hệ hỗ trợ hoặc xem bảng giá.`);
    } else {
      lines.push(`Chưa kích hoạt được tên Locket ${order.username}. Trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? 'Chưa xác định'}. Bạn có thể liên hệ hỗ trợ.`);
    }
    return this.showMenu(userId, lines.join('\n'));
  }
  async onPostActivation(userId, norm, conv) {
    const username = conv.data.username;
    if (norm === '1' || norm === '3') {
      if (this.management?.startAt) {
        this.syncManagementOwners?.(userId);
        return this.management.startAt(userId, username, norm === '1' ? 'ai' : 'access-code');
      }
      return this.websitePersonalization(userId, username);
    }
    if (norm === '2') return this.startGuide(userId, username);
    if (norm === '4') return this.startSupport(userId, { username, orderId: conv.data.orderId });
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
  showGuide(userId, device, username, index = 0) {
    const guide = this.guideFor(device);
    if (!guide?.steps?.length) return this.showMenu(userId, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    const total = guide.steps.length;
    const i = Math.min(Math.max(index, 0), total - 1);
    const lines = [
      'CÀI GOLD TỪNG BƯỚC', '',
      `Bước ${i + 1} trong ${total} bước:`, '',
      guide.steps[i], '',
      i + 1 < total
        ? 'Làm xong bước này thì gõ: tiếp'
        : 'Làm xong bước cuối này thì gõ: tiếp',
      'Không làm được thì gõ: không làm được',
      'Muốn xem tất cả các bước một lần thì gõ: xem hết',
      '',
      'Gửi menu để quay lại menu chính',
    ];
    const t = lines.join('\n');
    this.setStep(userId, 'guide', { device, username, guideIndex: i }, t);
    return [t];
  }
  showGuideAll(userId, device, username) {
    const guide = this.guideFor(device);
    if (!guide) return this.showMenu(userId, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    const lines = ['HƯỚNG DẪN CÀI GOLD', '', guide.title];
    if (username) lines.push('', `Tên Locket của bạn: ${username}`);
    lines.push('');
    guide.steps.forEach((s, idx) => lines.push(`${idx + 1}. ${s}`, ''));
    lines.push('1. Tôi đã cài xong', '2. Tôi đang gặp lỗi', '3. Xem lại từng bước', '', 'Gửi menu để quay lại menu chính');
    const t = lines.join('\n');
    this.setStep(userId, 'guide_all', { device, username }, t);
    return [t];
  }
  onGuide(userId, norm, conv) {
    const { device, username } = conv.data;
    const guide = this.guideFor(device);
    const total = guide?.steps?.length ?? 0;
    const i = conv.data.guideIndex ?? 0;
    if (['khong lam duoc', 'khong duoc', 'bi loi', 'gap loi'].includes(norm)) {
      const t = ['Đừng lo, mình nhờ người hỗ trợ bạn.', '',
        `Bạn đang vướng ở bước ${i + 1}. Bạn mô tả thêm chỗ vướng rồi gửi nhé, admin sẽ giúp bạn.`,
        'Nếu gửi ảnh lỗi, hãy che mã truy cập web và thông tin riêng của bạn.', '',
        'Gửi menu để quay lại menu chính.'].join('\n');
      this.setStep(userId, 'guide_error', { ...conv.data }, t);
      return [t];
    }
    if (norm === 'xem het') return this.showGuideAll(userId, device, username);
    if (['tiep', 'tiep tuc', 'xong', '1'].includes(norm)) {
      if (i + 1 < total) return this.showGuide(userId, device, username, i + 1);
      const t = ['BẠN ĐÃ ĐI HẾT CÁC BƯỚC', '',
        'Bạn mở Locket kiểm tra xem đã có Gold chưa nhé.', '',
        '1. Tôi đã cài xong, thấy Gold rồi',
        '2. Tôi chưa thấy Gold, cần hỗ trợ',
        '3. Xem lại từng bước từ đầu', '',
        'Gửi menu để quay lại menu chính'].join('\n');
      this.setStep(userId, 'guide_all', { device, username }, t);
      return [t];
    }
    if (norm === '0') {
      if (i > 0) return this.showGuide(userId, device, username, i - 1);
      return username ? this.showManageDetail(userId, username) : this.showMenu(userId);
    }
    return this.invalid(userId, conv);
  }
  onGuideAll(userId, norm, conv) {
    if (norm === '1') {
      this.audit('guide.customer-claimed-done', userId, conv.data.username);
      return this.showMenu(userId, 'BẠN ĐÃ HOÀN THÀNH HƯỚNG DẪN\n\nĐã ghi nhận bạn xác nhận cài xong.\nBạn lên website để cá nhân hóa Locket, hoặc mở lại hướng dẫn khi cần.');
    }
    if (norm === '2') {
      const t = ['Đừng lo, mình nhờ người hỗ trợ bạn.', '', 'Bạn mô tả chỗ bạn đang vướng rồi gửi nhé.', 'Nếu gửi ảnh lỗi, hãy che mã truy cập web và thông tin riêng của bạn.', '', 'Gửi menu để quay lại menu chính.'].join('\n');
      this.setStep(userId, 'guide_error', { ...conv.data }, t);
      return [t];
    }
    if (norm === '3') return this.showGuide(userId, conv.data.device, conv.data.username, 0);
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
    if (guide) { lines.push('', guide.title, ''); guide.steps.forEach((s, idx) => lines.push(`${idx + 1}. ${s}`, '')); }
    return this.showMenu(userId, lines.join('\n'));
  }
  websitePersonalization(userId, username) {
    const t = [
      'CÁ NHÂN HÓA TRÊN WEBSITE', '',
      ...(username ? [`Tên Locket của bạn: ${username}`, ''] : []),
      'Mở trang quản lý:',
      this.config.customerSiteUrl, '',
      'Đăng nhập bằng tên Locket và mã truy cập web của bạn, sau đó chọn mục muốn chỉnh (ghi chú, khung ảnh, Widget, biểu cảm...) và lưu thay đổi.', '',
      'Cá nhân hóa làm trên website này nhé. Bot chỉ để mua Gold, xem đơn, cài khóa AI và hỗ trợ.',
      'Xem lại mã truy cập web, bạn gõ: mã truy cập',
    ].join('\n');
    return this.showMenu(userId, t);
  }
  async startBotPersonalization(userId, username) {
    // Purchase-only bot: personalization lives on the website.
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
    if (norm === '2') return this.websitePersonalization(userId, conv.data.username);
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
        'Gửi menu để quay lại menu chính'].join('\n');
      this.setStep(userId, 'manage', {}, t);
      return [t];
    }
    const lines = ['CHỌN TÊN LOCKET', ''];
    linked.forEach((l, i) => lines.push(`${i + 1}. ${l.username}`));
    if (this.config.allowMultipleUsernames) lines.push('', `${linked.length + 1}. Liên kết thêm Locket`);
    lines.push('Gửi menu để quay lại menu chính');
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
    lines.push('LOCKET CỦA BẠN', '', `Tên Locket của bạn: ${username}`, '',
      '1. Xem hạn dùng và thông tin',
      '2. Cá nhân hóa trên website',
      '3. Cài khóa AI',
      '4. Hướng dẫn cài Gold',
      '5. Hủy liên kết với Zalo này',
      '6. Liên hệ hỗ trợ', '',
      'Gửi menu để quay lại menu chính');
    const t = lines.join('\n');
    this.setStep(userId, 'manage_detail', { username }, t);
    return [t];
  }
  async onManageDetail(userId, norm, conv) {
    const username = conv.data.username;
    if (!this.linksFor(userId).some((l) => l.username === username)) {
      return this.showMenu(userId, `Tên Locket ${username} không còn liên kết với Zalo này. Hãy chọn tài khoản khác hoặc xác minh lại.`);
    }
    switch (norm) {
      case '1': {
        const perm = await this.backend.checkPermission({ zaloUserId: userId, username, action: 'view' });
        if (!perm.allowed) return this.showMenu(userId, `Bạn cần xác minh quyền quản lý tên Locket ${username} trước khi tiếp tục.`);
        const acc = await this.backend.getAccount({ username, zaloUserId: userId });
        const lines = ['THÔNG TIN LOCKET', '', `Tên Locket của bạn: ${acc.username}`,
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
      case '3': {
        if (this.management?.startAt) {
          this.syncManagementOwners?.(userId);
          return this.management.startAt(userId, username, 'ai');
        }
        return this.websitePersonalization(userId, username);
      }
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
    const t = ['TÔI ĐÃ MUA RỒI, MUỐN CÀI ĐẶT', '',
      'Trước tiên bạn gửi tên Locket của bạn nhé.',
      'Tên Locket là tên bạn dùng để đăng nhập Locket.',
      'Ví dụ: hina.locket', '',
      'Bước sau mình sẽ hỏi mã truy cập web admin đã gửi cho bạn.', '',
      'Không hiểu thì gõ: trợ giúp. Quay lại menu chính thì gửi: menu'].join('\n');
    this.setStep(userId, 'link_username', {}, t);
    return [t];
  }
  onLinkUsername(userId, text, conv) {
    const username = String(text).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) return ['Tên Locket này mình chưa đọc được. Ví dụ tên đúng: hina.locket. Bạn kiểm tra rồi gửi lại nhé.', conv.lastPrompt];
    const owner = this.linkOwner(username);
    if (owner?.zaloUserId === userId) return this.showManageDetail(userId, username, `Tên Locket ${username} đã nằm trong danh sách Locket của bạn.`);
    if (owner) return this.showMenu(userId, 'Chưa thể liên kết tên Locket này. Vui lòng liên hệ hỗ trợ để xác minh quyền quản lý.');
    const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Tên Locket của bạn: ${username}`, '',
      'Gửi mã truy cập web mà admin đã gửi cho bạn để tiếp tục. Mã này chứng minh Locket này là của bạn.',
      'Không gửi mật khẩu Locket hoặc mã OTP.', '',
      'Gửi menu để quay lại menu chính.'].join('\n');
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
      return this.showMenu(userId, 'Chưa thể liên kết tên Locket này. Vui lòng liên hệ hỗ trợ để xác minh quyền quản lý.');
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
    return this.showManageDetail(userId, username, `Đã liên kết tên Locket ${username}.`);
  }
  startUnlink(userId, username) {
    const link = this.linksFor(userId).find((l) => l.username === username);
    const last = Date.parse(link?.lastVerifiedAt ?? 0);
    if (this.now() - last > this.config.sensitiveReverifyMs) {
      const t = ['XÁC MINH QUYỀN QUẢN LÝ', '', `Tên Locket của bạn: ${username}`, '',
        'Gửi lại mã truy cập web mà admin đã gửi cho bạn để xác minh trước khi hủy liên kết.',
        'Không gửi mật khẩu Locket hoặc mã OTP.', '',
        'Gửi menu để quay lại menu chính.'].join('\n');
      this.setStep(userId, 'unlink_code', { username }, t);
      return [t];
    }
    const t = ['XÁC NHẬN HỦY LIÊN KẾT', '', `Tên Locket của bạn: ${username}`, '',
      'Zalo này sẽ không còn quyền quản lý tài khoản trên bot.',
      'Locket, đơn hàng và quyền lợi đã có vẫn được giữ nguyên.', '',
      '1. Xác nhận hủy liên kết', 'Gửi menu để quay lại menu chính'].join('\n');
    this.setStep(userId, 'unlink_confirm', { username }, t);
    return [t];
  }
  doUnlink(userId, username) {
    this.store.delete('links', `${userId}:${username}`);
    this.audit('link.removed', userId, username);
    return this.showMenu(userId, `Đã hủy liên kết tên Locket ${username} với Zalo này. Dữ liệu và quyền lợi Locket vẫn được giữ nguyên.`);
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
        'Bạn chưa có đơn nào.', '',
        '1. Dùng thử Gold 24 giờ',
        '2. Hỗ trợ tìm đơn đã mua', '',
        'Gửi menu để quay lại menu chính'].join('\n');
      this.setStep(userId, 'orders_empty', {}, t);
      return [t];
    }
    const lines = ['ĐƠN HÀNG CỦA TÔI', ''];
    orders.slice(0, 10).forEach((o, i) => {
      lines.push(`${i + 1}. ${o.code ?? o.id} — ${ORDER_STATUS_LABELS[o.status] ?? 'Chưa xác định'}`,
        `Tên Locket của bạn: ${o.username}`,
        `Tạo lúc: ${formatTimeVN(o.createdAt)}`, '');
    });
    lines.push('Chọn số để xem chi tiết.', 'Gửi menu để quay lại menu chính');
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
      `Tên Locket của bạn: ${order.username}`,
      `Gói: ${order.packageCode === 'trial_24h' ? 'Gold dùng thử 24 giờ' : 'Locket Gold'}`,
      order.price === 0 ? 'Chi phí: miễn phí' : `Giá: ${formatVnd(order.price)}`,
      `Trạng thái: ${ORDER_STATUS_LABELS[order.status] ?? 'Chưa xác định'}`,
      `Cập nhật lần cuối: ${formatTimeVN(order.updatedAt)}`,
    );
    if (order.expiresAt) lines.push(`Hết hạn: ${formatTimeVN(order.expiresAt)}`);
    if (['awaiting_payment', 'awaiting_confirmation'].includes(order.status)) {
      lines.push('', '1. Tôi đã chuyển khoản', '2. Kiểm tra trạng thái mới nhất',
        '3. Hỗ trợ về đơn này', '', 'Gửi menu để quay lại menu chính');
    } else {
      lines.push('', '1. Kiểm tra trạng thái mới nhất', '2. Hỗ trợ về đơn này', '', 'Gửi menu để quay lại menu chính');
    }
    const t = lines.join('\n');
    this.setStep(userId, 'order_detail', { orderId: order.id, username: order.username }, t);
    return [t];
  }
  async onOrderDetail(userId, norm, conv) {
    const order = this.orders.byId(conv.data.orderId);
    if (!order || order.zaloUserId !== userId) return this.showMenu(userId, 'Không tìm thấy đơn trong phạm vi tài khoản của bạn. Kiểm tra lại hoặc liên hệ hỗ trợ.');
    if (norm === '0') return this.showOrders(userId);
    const paidOpen = ['awaiting_payment', 'awaiting_confirmation'].includes(order.status);
    if (paidOpen && norm === '1') return this.claimPaid(userId, order);
    if (paidOpen && norm === '3') return this.startSupport(userId, { username: order.username, orderId: order.id });
    if (!paidOpen && norm === '2') return this.startSupport(userId, { username: order.username, orderId: order.id });
    if (norm !== (paidOpen ? '2' : '1')) return this.invalid(userId, conv);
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
    if (['completed','paid_24h_pending_upgrade'].includes(saved.status)) return this.reportOrder(userId, saved, null, backendOrder);
    return this.showOrderDetail(userId, saved, `Đã tải trạng thái mới nhất của đơn ${saved.code ?? saved.id}.`);
  }
  /** Server -> bot -> customer notice (customer_message command).
   *  Returns texts for the poller to send. Delivery secrets are fetched
   *  through the authenticated backend channel, never from the payload. */
  async handleCustomerMessage(payload = {}) {
    const userId = payload.zaloUserId;
    if (!userId) return [];
    const order = payload.orderCode ? this.orders.byCode(payload.orderCode) : null;
    // Purchased package is never named back to the customer here.
    if (payload.kind === 'paid_upgraded') {
      if (order) this.orders.update(order, { status: 'completed' });
      return [[
        'ĐÃ NÂNG CẤP XONG', '',
        `Mã đơn: ${payload.orderCode ?? ''}`,
        ...(payload.username ? [`Tên Locket của bạn: ${payload.username}`] : []), '',
        'Admin đã hoàn tất nâng cấp đúng gói bạn đã mua. Bạn mở Locket kiểm tra lại nhé.',
        'Cần hỗ trợ thêm cứ nhắn bot gõ: hỗ trợ',
      ].join('\n')];
    }
    if (payload.kind === 'paid_rejected') {
      if (order) this.orders.update(order, { status: 'cancelled' });
      return [[
        'ĐƠN ĐÃ HỦY', '',
        `Mã đơn: ${payload.orderCode ?? ''}`,
        ...(payload.username ? [`Tên Locket của bạn: ${payload.username}`] : []),
        ...(payload.reason ? ['', `Lý do: ${payload.reason}`] : []), '',
        'Nếu bạn đã chuyển khoản, nhắn bot gõ: hỗ trợ — admin sẽ kiểm tra và xử lý cho bạn.',
      ].join('\n')];
    }
    if (payload.kind === 'paid_review') {
      if (order) this.orders.update(order, { status: 'review' });
      return [[
        'ĐÃ NHẬN THANH TOÁN, ĐANG KIỂM TRA', '',
        `Mã đơn: ${payload.orderCode ?? ''}`,
        'Admin đang kiểm tra để kích hoạt cho bạn. Bạn không cần chuyển lại.',
        'Có kết quả bot sẽ báo ngay tại đây.',
      ].join('\n')];
    }
    if (payload.kind === 'payment_confirmed' || payload.kind === 'paid_activated') {
      // Settle through the backend: activation + delivery happen there.
      if (order) {
        const backendOrder = await this.backend.getOrderStatus({
          idempotencyKey: order.idempotencyKey, orderId: order.code, zaloUserId: userId,
        }).catch(() => null);
        if (backendOrder) {
          const saved = this.saveBackendOrder(order, backendOrder);
          if (['completed','paid_24h_pending_upgrade'].includes(saved.status)) return this.reportOrder(userId, saved, null, backendOrder);
          if (payload.kind === 'paid_activated') return this.reportOrder(userId, saved, null, backendOrder);
        }
      }
      return [[
        'ĐÃ XÁC NHẬN THANH TOÁN', '',
        `Mã đơn: ${payload.orderCode ?? ''}`,
        'Gold sẽ được kích hoạt cho bạn dùng ngay, admin sẽ hoàn tất nâng cấp đúng gói bạn đã mua trong thời gian sớm nhất. Xong bot sẽ báo và hướng dẫn cài đặt ngay tại đây.',
      ].join('\n')];
    }
    return [];
  }
  startSupport(userId, { username, orderId }) {
    const known = username ?? this.knownUsername(userId);
    const lines = ['HỖ TRỢ LOCKET STUDIO', '',
      'Bạn cần hỗ trợ vấn đề gì?',
      'Bạn cứ viết vấn đề của bạn rồi gửi. Ví dụ: mình cài xong mà chưa thấy Gold', '',
      'Nếu gửi ảnh lỗi, hãy che mã truy cập web và thông tin riêng.',
      'Không gửi mật khẩu, OTP hoặc khóa AI.', '',
      'Bạn cũng có thể nhắn admin:',
      this.config.adminContactUrl, '',
      'Gửi menu để quay lại menu chính.'];
    if (known) lines.splice(2, 0, `Tên Locket của bạn: ${known}`, '');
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
