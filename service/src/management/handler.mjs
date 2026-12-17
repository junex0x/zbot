// In-bot Locket management conversation module.
//
// Wired into the bot core (service/index.mjs + conversation/engine.mjs):
//   const mgmt = new ManagementHandler({ backend, config, linksFor, logger, downloader });
//   // core menu item "3. Quản lý Locket của tôi" -> await mgmt.start(zaloUserId)
//   // every inbound private event -> const r = await mgmt.handle(event);
//   //   r === null  => not a management step, core handles it
//   //   r === []    => consumed, send nothing
//   //   r === [..]  => send these texts in order
// Event shape: core adapter event {eventId, zaloUserId, text, isGroup, isOwn}
// plus optional attachment {url, fileName?, size?} surfaced by the adapter.
// Sessions are in-memory only: uploaded bytes must never be persisted.
//
// Rules enforced here: permission + expiry checked before every backend
// operation; fresh reads before edits; only requested fields sent;
// confirmations for delete/major changes; success claimed only after the
// backend confirms; ambiguous writes => "Cần kiểm tra", never auto-retried;
// no secrets in logs or replies (DNS link and the access code only to the
// verified owner in private chat — the code once, after a fresh
// confirmation, never in the session prompt; AI key attach in chat only
// after an explicit warning +
// masked confirmation, held in in-memory session only, never logged,
// echoed, or persisted — owner approved 2026-12-16).

import {
  validateNoteText, parseDateVN, formatDateVN, formatTimeVN,
  validatePreferenceField, validateFrameImage, validatePreviewImage,
  validateAttachmentUrl, validateEmojiSet, validateMusicFile,
  validateAiAccountId, validateAiToken, validateAiRawKey, maskAiKeyLabel,
  NOTE_MAX_COUNT, NOTE_MAX_CHARS, NOTE_THEMES, noteThemeLabel,
  MUSIC_UPLOAD_MAX_BYTES,
  FRAME_MAX_DOWNLOAD_BYTES, WIDGET_MODES, WIDGET_THEMES, COUNT_PRESETS,
  REACTION_PRESETS, STREAK_STYLES, MUSIC_AUDIO_MODES, MUSIC_PRESETS, BONUS_APPS,
} from './validate.mjs';
import { ANDROID_GUIDE_MISSING } from './guide.mjs';
import { GROUP_KEYWORDS } from '../../conversation/keywords.mjs';
import { canonicalChoice, isHelp } from '../../util.mjs';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim().replace(/\s+/g, ' ')
  .replace(/^([0-9]+)[.)]$/, '$1').replace(/[!?.,;:~]+$/g, '').trim();

export const MANAGEMENT_GROUPS = [
  // Cài đặt Gold
  { id: 'guide', label: 'Hướng dẫn cài Gold', section: 'Cài đặt Gold' },
  { id: 'dns', label: 'Hồ sơ cài Gold (link để cài vào iPhone)', section: 'Cài đặt Gold' },
  { id: 'ai', label: 'Khóa AI (để dùng tính năng AI)', section: 'Cài đặt Gold' },
  // Cá nhân hóa
  { id: 'notes', label: 'Ghi chú', section: 'Cá nhân hóa' },
  { id: 'frames', label: 'Khung ảnh Photobooth', section: 'Cá nhân hóa' },
  { id: 'widget', label: 'Widget (hiển thị sinh nhật, ngày yêu, đếm ngày)', section: 'Cá nhân hóa' },
  { id: 'reaction', label: 'Biểu cảm khi thả tim (Reaction)', section: 'Cá nhân hóa' },
  { id: 'streak', label: 'Chuỗi ngày liên tiếp (Streak)', section: 'Cá nhân hóa' },
  { id: 'goldDate', label: 'Ngày tham gia Gold', section: 'Cá nhân hóa' },
  { id: 'music', label: 'Đĩa nhạc', section: 'Cá nhân hóa' },
  { id: 'bonus', label: 'Ứng dụng đi kèm', section: 'Cá nhân hóa' },
  // Tài khoản
  { id: 'account', label: 'Xem hạn dùng và thông tin', section: 'Tài khoản' },
  { id: 'access-code', label: 'Xem lại mã truy cập web của tôi', section: 'Tài khoản' },
  { id: 'unsupported', label: 'Tính năng khác và hỗ trợ', section: 'Tài khoản' },
];

// Purchase-only bot (owner 2026-12-17): personalization groups stay in
// code dormant but are unreachable from menus, keywords and startAt.
export const BOT_GROUPS = ['guide', 'dns', 'ai', 'account', 'access-code'];

const UNSUPPORTED_TEXT = [
  'TÍNH NĂNG KHÁC VÀ HỖ TRỢ', '',
  '- Số ngày Streak: hiện chỉ hỗ trợ đổi kiểu hiển thị, không sửa số ngày.',
  '- Lượt dùng AI riêng cho từng tên Locket: hiện chưa có dữ liệu thống kê riêng.',
  '- Người đã xem Locket: danh sách người xem không được hệ thống cung cấp qua API, nên bot không xem được ai đã xem Locket của bạn.',
  '- Cài Gold: Locket Gold chỉ hỗ trợ iPhone/iPad, chưa hỗ trợ Android.',
  '- Hồ sơ cài Gold: tạo link mới không mặc nhiên thu hồi mọi hồ sơ cũ, và hệ thống không có chức năng thu hồi hẳn link cài đặt.',
].join('\n');

export class ManagementHandler {
  constructor({ backend, config = {}, linksFor, logger = null, now = () => Date.now(), downloader = null,
    onLinkMore = null, onUnlink = null, onActivateAnother = null, onSelectUsername = null, onUseGroup = null }) {
    if (!backend) throw new Error('ManagementHandler cần backend client');
    this.backend = backend;
    this.config = config;
    this.linksFor = linksFor ?? (() => []);
    this.logger = logger;
    this.now = now;
    this.downloader = downloader; // async ({url, maxBytes}) -> Uint8Array
    // Core-owned link/unlink flows, offered on the choice screen when wired.
    this.onLinkMore = onLinkMore; // async (userId) -> replies[]
    this.onUnlink = onUnlink; // async (userId, username) -> replies[]
    this.onActivateAnother = onActivateAnother; // async (userId) -> replies[] (core startActivation)
    this.onSelectUsername = onSelectUsername; // (userId, username) -> remember last managed
    this.onUseGroup = onUseGroup; // (userId, group) -> recent shortcuts on home
    this.sessions = new Map();
  }

  // ---------- session helpers ----------
  #set(userId, step, data, prompt) {
    this.sessions.set(userId, {
      step, data, lastPrompt: prompt,
      expiresAt: this.now() + (this.config.sessionTtlMs ?? 15 * 60 * 1000),
    });
    return [prompt];
  }
  #clear(userId) { this.sessions.delete(userId); }
  /** Drop expired sessions (they may hold an AI key / file bytes in memory). */
  #purgeExpired() {
    const now = this.now();
    for (const [userId, s] of this.sessions) {
      if (now > s.expiresAt) this.sessions.delete(userId);
    }
  }
  clearSession(userId) { this.#clear(userId); }
  clearAllSessions() { this.sessions.clear(); }
  #groupEnabled(id) {
    const toggles = this.config.personalizationGroups ?? {};
    return toggles[id] !== false; // admin explicitly disabling wins
  }
  #guide() { return this.config.managementGuide ?? this.config.guide ?? {}; }
  #siteUrl() { return this.config.customerSiteUrl ?? ''; }
  #log(action, username) { this.logger?.info?.(`management.${action}`, { username: username ?? null }); }

  async #guard(userId, username, { write = false } = {}) {
    let perm;
    try {
      perm = await this.backend.checkPermission({ zaloUserId: userId, username, action: write ? 'write' : 'view' });
    } catch (err) {
      this.logger?.warn?.('Kiểm tra quyền quản lý thất bại',
        { username, error: String(err?.code ?? err?.message ?? err).slice(0, 200),
          ...(err?.status ? { status: err.status } : {}) });
      return { error: 'Chưa kiểm tra được quyền quản lý lúc này. Bạn thử lại sau; bot chưa thực hiện thay đổi.' };
    }
    if (!perm.allowed) {
      return { error: `Bạn cần xác minh quyền quản lý tên Locket ${username} trước khi tiếp tục.` };
    }
    if (write && perm.expired) {
      return { error: 'Quyền chỉnh sửa hiện đã hết hạn. Bạn vẫn có thể xem thông tin được phép hoặc liên hệ admin để mua/gia hạn Gold.' };
    }
    return { expired: Boolean(perm.expired) };
  }

  /** Map backend errors to honest Vietnamese; never leak raw provider codes. */
  #errorText(e, username) {
    switch (e?.code) {
      case 'FORBIDDEN': return `Quyền quản lý tên Locket ${username} đã thay đổi. Bot chưa áp dụng yêu cầu này. Vui lòng kiểm tra lại liên kết hoặc liên hệ hỗ trợ.`;
      case 'EXPIRED': return 'Quyền chỉnh sửa hiện đã hết hạn. Bạn vẫn có thể xem thông tin được phép hoặc liên hệ admin để mua/gia hạn Gold.';
      case 'QUOTA_FULL': case 'BODY_TOO_LARGE': case 'INVALID_IMAGE':
      case 'INVALID_INPUT': case 'NOT_FOUND':
        return e.message; // backend messages are already customer-safe Vietnamese
      case 'TIMEOUT': case 'AMBIGUOUS':
        return 'Thay đổi đang được kiểm tra. Chưa thể xác nhận đã lưu; bạn chưa cần gửi lại để tránh thao tác trùng.';
      case 'RATE_LIMITED':
        return 'Thao tác quá nhanh. Bạn chờ một phút rồi thử lại nhé; chưa có thay đổi mới nào được lưu.';
      case 'NOT_INSTALLED':
        return 'Tính năng này chưa sẵn sàng trên hệ thống. Bạn liên hệ admin để kiểm tra; chưa có thay đổi mới nào được lưu.';
      case 'UNSUPPORTED':
        return 'Tính năng này chưa được hỗ trợ qua bot Zalo. Bạn có thể dùng website hoặc liên hệ hỗ trợ.';
      default:
        return 'Chưa gửi được thay đổi. Dữ liệu đã lưu trước đó vẫn được giữ nguyên. Bạn có thể thử lại.';
    }
  }

  // ---------- entry ----------
  async #usernames(userId) {
    const links = (await this.linksFor(userId)) ?? [];
    return links.map((l) => (typeof l === 'string' ? l : l.username)).filter(Boolean);
  }

  /** Plan/expiry per username via backend overview, degrading per account:
   *  overview failure (or no overview method) falls back to getAccount per
   *  username; an account that still fails maps to null and is shown as
   *  "chưa tải được" instead of blocking the whole screen. */
  async #accountsByUsername(userId, usernames) {
    const map = new Map(usernames.map((u) => [u, null]));
    if (typeof this.backend.getOverview === 'function') {
      try {
        const r = await this.backend.getOverview({ zaloUserId: userId });
        for (const acc of r?.accounts ?? []) {
          if (acc?.username && map.has(acc.username)) map.set(acc.username, acc);
        }
        const missing = usernames.filter((u) => !map.get(u));
        await Promise.all(missing.map(async (u) => {
          try { map.set(u, await this.backend.getAccount({ zaloUserId: userId, username: u })); }
          catch { /* stays null: degraded line for this account only */ }
        }));
        return map;
      } catch { /* fall through to per-account reads */ }
    }
    await Promise.all(usernames.map(async (u) => {
      try { map.set(u, await this.backend.getAccount({ zaloUserId: userId, username: u })); }
      catch { /* stays null: degraded line for this account only */ }
    }));
    return map;
  }

  #daysLeftText(expiresAt) {
    const t = Date.parse(expiresAt ?? '');
    if (Number.isNaN(t)) return null;
    const diff = t - this.now();
    if (diff <= 0) return 'đã hết hạn';
    return `còn khoảng ${Math.ceil(diff / 86400000)} ngày`;
  }

  /** Framed plan/expiry lines for one account (overview + choice screens). */
  #planLines(account, indent = '') {
    if (!account) return [`${indent}Chưa tải được thông tin gói lúc này.`];
    const lines = [`${indent}Gói: ${account.plan ?? 'Chưa có thông tin'}`];
    if (account.expiresAt) {
      const left = this.#daysLeftText(account.expiresAt);
      lines.push(`${indent}Hết hạn Gold: ${formatTimeVN(account.expiresAt)}${left ? ` (${left})` : ''}`);
    } else {
      lines.push(`${indent}Hết hạn Gold: Chưa có thông tin`);
    }
    if (account.active === false) lines.push(`${indent}Trạng thái Gold: Chưa hoạt động hoặc đã hết hạn`);
    return lines;
  }

  async start(userId) {
    this.#purgeExpired();
    const usernames = await this.#usernames(userId);
    if (!usernames.length) {
      this.#clear(userId);
      return ['LOCKET CỦA TÔI\n\nBạn chưa liên kết tên Locket nào với Zalo này.\n\nBạn gửi menu để quay lại menu chính, rồi chọn dùng thử hoặc liên kết tên Locket đã mua.'];
    }
    if (usernames.length === 1) return this.#choice(userId, usernames[0]);
    const accounts = await this.#accountsByUsername(userId, usernames);
    const lines = ['CHỌN TÊN LOCKET', ''];
    usernames.forEach((u, i) => {
      lines.push(`${i + 1}. ${u}`, ...this.#planLines(accounts.get(u), '   '), '');
    });
    const actions = [];
    if (this.onActivateAnother) actions.push(['activate-another', 'Mua/kích hoạt Gold cho tên Locket khác']);
    if (this.onLinkMore) actions.push(['link-more', 'Liên kết thêm Locket']);
    actions.forEach(([, label], i) => lines.push(`${usernames.length + i + 1}. ${label}`));
    if (actions.length) lines.push('');
    lines.push('Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_choose_username',
      { usernames, actions: actions.map(([id]) => id) }, lines.join('\n'));
  }

  /** Deep link into one management group for an already-linked username
   *  (post-activation shortcuts). Ownership is checked against the core
   *  links first; the group itself still runs the backend guard. */
  async startAt(userId, username, group = 'choice') {
    const usernames = await this.#usernames(userId);
    if (!username || !usernames.includes(username)) {
      this.#clear(userId);
      return [[
        'CẦN XÁC MINH QUYỀN QUẢN LÝ', '',
        ...(username ? [`Tên Locket của bạn: ${username}`, ''] : []),
        'Bạn cần xác minh quyền quản lý tên Locket này trước khi tiếp tục.',
        'Bạn gửi menu để quay lại menu chính, hoặc gõ: hỗ trợ.',
      ].join('\n')];
    }
    if (group === 'choice') return this.#choice(userId, username);
    if (group === 'access-code') return this.#accessCodeConfirm(userId, username, 'choice');
    return this.#openGroup(userId, username, group);
  }

  /** Current management step/username for conversation reporting (no text). */
  sessionInfo(userId) {
    this.#purgeExpired();
    const s = this.sessions.get(userId);
    if (!s) return null;
    return { step: s.step, username: s.data?.username ?? null };
  }

  async #choice(userId, username, prefixFrame = null) {
    this.onSelectUsername?.(userId, username);
    const [usernames, accounts] = await Promise.all([
      this.#usernames(userId),
      this.#accountsByUsername(userId, [username]),
    ]);
    const actions = [
      ['dns', 'Hồ sơ cài Gold (link để cài vào iPhone)'],
      ['ai', 'Cài khóa AI (để dùng tính năng AI)'],
      ['guide', 'Cài đặt Gold trên iPhone (từng bước)'],
      ['access-code', 'Xem lại mã truy cập web của tôi'],
      ['website', 'Cá nhân hóa Locket trên website'],
    ];
    if (usernames.length > 1) actions.push(['switch', 'Đổi tên Locket']);
    if (this.onActivateAnother) actions.push(['activate-another', 'Mua/kích hoạt Gold cho tên Locket khác']);
    if (this.onLinkMore) actions.push(['link-more', 'Liên kết thêm Locket']);
    if (this.onUnlink) actions.push(['unlink', 'Hủy liên kết với Zalo này']);
    const lines = [
      'LOCKET CỦA BẠN', '',
      `Tên Locket của bạn: ${username}`,
      ...this.#planLines(accounts.get(username)), '',
      'Bạn muốn làm gì? Chỉ cần gõ số rồi gửi. Ví dụ: gõ 1',
      '',
      ...actions.map(([, label], i) => `${i + 1}. ${label}`), '',
      'Gửi menu để quay lại menu chính',
      'Không hiểu thì gõ: trợ giúp',
    ];
    this.#set(userId, 'mgmt_choice',
      { username, actions: actions.map(([id]) => id) }, lines.join('\n'));
    return prefixFrame ? [prefixFrame, lines.join('\n')] : [lines.join('\n')];
  }

  #websiteScreen(userId, username) {
    return this.#set(userId, 'mgmt_website', { username }, [
      'CÁ NHÂN HÓA TRÊN WEBSITE', '',
      `Tên Locket của bạn: ${username}`, '',
      'Bạn lên website này để cá nhân hóa Locket (ghi chú, khung ảnh,',
      'Widget, biểu cảm...):',
      this.#siteUrl(), '',
      'Đăng nhập bằng tên Locket và mã truy cập web của bạn, sau đó chọn',
      'mục muốn chỉnh và lưu thay đổi.',
      'Xem lại mã truy cập web, bạn gõ: mã truy cập', '',
      'Gửi menu để quay lại menu chính',
    ].join('\n'));
  }

  /** Fresh confirmation before the access code is fetched/shown once. */
  async #accessCodeConfirm(userId, username, returnTo = 'choice') {
    const g = await this.#guard(userId, username);
    if (g.error) { this.#clear(userId); return [g.error]; }
    const t = [
      'XEM LẠI MÃ TRUY CẬP WEB', '',
      `Tên Locket của bạn: ${username}`, '',
      'Mã truy cập web của bạn sẽ hiện một lần trong cuộc trò chuyện riêng này.',
      'Giữ riêng mã này, không chia sẻ cho người khác.',
      'Sau khi xem, bạn nên xóa tin nhắn chứa mã.', '',
      'Gõ 1 hoặc gõ đồng ý để hiện mã truy cập web',
      'Gửi menu để quay lại menu chính',
    ].join('\n');
    return this.#set(userId, 'mgmt_access_code_confirm', { username, returnTo }, t);
  }

  #accessCodeReturn(userId, username, returnTo, frame) {
    if (returnTo === 'menu') return this.#menu(userId, username, frame);
    return returnTo === 'account'
      ? this.#accountQuickMenu(userId, username, null, frame)
      : this.#choice(userId, username, frame);
  }

  async #showAccessCode(userId, username, returnTo) {
    const g = await this.#guard(userId, username);
    if (g.error) { this.#clear(userId); return [g.error]; }
    let result = null;
    if (typeof this.backend.getAccessCode === 'function') {
      try {
        result = await this.backend.getAccessCode({ zaloUserId: userId, username });
      } catch (e) {
        if (e?.code === 'FORBIDDEN') { this.#clear(userId); return [this.#errorText(e, username)]; }
        result = null; // unavailable path below, never a guessed code
      }
    }
    if (!result?.accessCode) {
      const lines = [
        'CHƯA XEM ĐƯỢC MÃ TRUY CẬP WEB', '',
        `Tên Locket của bạn: ${username}`, '',
        'Hệ thống hiện chưa cung cấp lại mã truy cập cho tài khoản này qua bot.',
        'Bạn gõ: hỗ trợ — admin sẽ kiểm tra giúp bạn.',
      ];
      if (this.config.adminContactUrl) lines.push('Hoặc liên hệ admin:', this.config.adminContactUrl);
      return this.#accessCodeReturn(userId, username, returnTo, lines.join('\n'));
    }
    this.#log('access-code.view', username); // action only, never the code
    // The code lives only in this one frame: not in the session prompt,
    // so an invalid reply can never resend it.
    const frame = [
      'MÃ TRUY CẬP WEB CỦA BẠN', '',
      `Tên Locket của bạn: ${username}`, '',
      'Mã truy cập web:',
      result.accessCode, '',
      'Giữ riêng mã này, không chia sẻ cho người khác.',
      'Bạn nên xóa tin nhắn này sau khi lưu mã ở nơi an toàn.',
    ].join('\n');
    return this.#accessCodeReturn(userId, username, returnTo, frame);
  }

  #menu(userId, username, prefix) {
    const groups = MANAGEMENT_GROUPS.filter((g) => BOT_GROUPS.includes(g.id) && this.#groupEnabled(g.id));
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('LOCKET CỦA BẠN', '', `Tên Locket của bạn: ${username}`, '',
      'Bạn muốn làm gì? Chỉ cần gõ số rồi gửi. Ví dụ: gõ 1');
    let section = null;
    groups.forEach((g, i) => {
      if (g.section !== section) { section = g.section; lines.push('', section.toUpperCase()); }
      lines.push(`${i + 1}. ${g.label}`);
    });
    lines.push('', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_menu', { username, groups: groups.map((g) => g.id) }, lines.join('\n'));
  }

  async handle(event) {
    const { zaloUserId: userId, text } = event ?? {};
    if (!userId || event.isOwn) return null;
    if (event.isGroup) return this.sessions.has(userId) ? [] : null; // private only
    const s = this.sessions.get(userId);
    this.#purgeExpired(); // other users' expired sessions (may hold secrets)
    if (!s) return null;
    if (this.now() > s.expiresAt) {
      this.#clear(userId);
      return ['Phiên thao tác đã hết hạn. Bạn gửi start để khởi động lại bot, hoặc gửi menu để quay lại menu chính. Đơn đã tạo và dữ liệu đã lưu vẫn được giữ nguyên.'];
    }
    let n = norm(text);
    if (isHelp(n)) return this.#help(s);
    const TEXT_STEPS = ['mgmt_note_add', 'mgmt_pinned_set', 'mgmt_note_edit',
      'mgmt_frame_name', 'mgmt_frame_file', 'mgmt_frame_preview_file',
      'mgmt_frame_rename', 'mgmt_pref_input', 'mgmt_reaction_custom',
      'mgmt_gold_date_input', 'mgmt_ai_attach_account', 'mgmt_ai_attach_token',
      'mgmt_ai_attach_raw', 'mgmt_music_file'];
    if (!TEXT_STEPS.includes(s.step) && s.step !== 'mgmt_guide') n = canonicalChoice(n);
    if (['start', 'menu', 'trang chu', 'home'].includes(n)) { this.#clear(userId); return null; } // core shows home
    if (n === 'huy') { this.#clear(userId); return null; } // core cancels to home
    if (n === 'quay lai') n = '0'; // consistent back everywhere
    // Keyword shortcuts jump between groups from any list screen (never
    // from a text/file input step, where the word may be content).
    const NAV_STEPS = ['mgmt_choose_username', 'mgmt_choice', 'mgmt_menu',
      'mgmt_account_quick', 'mgmt_notes', 'mgmt_frames', 'mgmt_widget',
      'mgmt_reaction', 'mgmt_streak', 'mgmt_gold_date', 'mgmt_ai',
      'mgmt_dns', 'mgmt_music', 'mgmt_bonus', 'mgmt_guide'];
    const groupByKeyword = GROUP_KEYWORDS;
    if (NAV_STEPS.includes(s.step) && groupByKeyword[n] && s.data.username) {
      try { return await this.#openGroup(userId, s.data.username, groupByKeyword[n]); }
      catch (e) { return this.#menu(userId, s.data.username, this.#errorText(e, s.data.username)); }
    }
    try {
      return await this.#dispatch(userId, s, n, String(text ?? ''), event);
    } catch (e) {
      const username = s.data.username ?? '';
      this.logger?.warn?.('Thao tác quản lý thất bại',
        { username: username || null, error: String(e?.code ?? 'unknown').slice(0, 80) });
      if (!username) {
        this.#clear(userId);
        return [this.#errorText(e, username), 'Bạn gửi menu để quay lại menu chính.'];
      }
      return this.#menu(userId, username, this.#errorText(e, username));
    }
  }

  async #dispatch(userId, s, n, text, event) {
    const { username } = s.data;
    switch (s.step) {
      case 'mgmt_choose_username': {
        if (n === '0') { this.#clear(userId); return null; }
        const idx = Number(n);
        const u = s.data.usernames[idx - 1];
        if (u) return this.#choice(userId, u);
        const action = (s.data.actions ?? [])[idx - s.data.usernames.length - 1];
        if (action === 'activate-another' && this.onActivateAnother) {
          this.#clear(userId); return this.onActivateAnother(userId);
        }
        if (action === 'link-more' && this.onLinkMore) {
          this.#clear(userId); return this.onLinkMore(userId);
        }
        return this.#invalid(s);
      }
      case 'mgmt_choice': {
        if (n === '0') { this.#clear(userId); return null; }
        const action = (s.data.actions ?? [])[Number(n) - 1];
        switch (action) {
          case 'website': return this.#websiteScreen(userId, username);
          case 'in-bot': return this.#websiteScreen(userId, username);
          case 'guide': return this.#guideDevice(userId, username);
          case 'dns': return this.#openGroup(userId, username, 'dns');
          case 'ai': return this.#openGroup(userId, username, 'ai');
          case 'access-code': return this.#accessCodeConfirm(userId, username, 'choice');
          case 'switch': return this.start(userId);
          case 'activate-another':
            if (this.onActivateAnother) { this.#clear(userId); return this.onActivateAnother(userId); }
            return this.#invalid(s);
          case 'link-more':
            if (this.onLinkMore) { this.#clear(userId); return this.onLinkMore(userId); }
            return this.#invalid(s);
          case 'unlink':
            if (this.onUnlink) { this.#clear(userId); return this.onUnlink(userId, username); }
            return this.#invalid(s);
          default: return this.#invalid(s);
        }
      }
      case 'mgmt_website': {
        if (n === '0') return this.#choice(userId, username);
        return this.#invalid(s);
      }
      case 'mgmt_account_quick': {
        if (n === '0') return this.#menu(userId, username);
        const action = (s.data.actions ?? [])[Number(n) - 1];
        switch (action) {
          case 'dns': return this.#openGroup(userId, username, 'dns');
          case 'ai': return this.#openGroup(userId, username, 'ai');
          case 'access-code': return this.#accessCodeConfirm(userId, username, 'account');
          case 'guide': return this.#guideDevice(userId, username);
          case 'switch': return this.start(userId);
          default: return this.#invalid(s);
        }
      }
      case 'mgmt_access_code_confirm': {
        if (n === '0') return this.#accessCodeReturn(userId, username, s.data.returnTo, null);
        if (n === '1') return this.#showAccessCode(userId, username, s.data.returnTo);
        return this.#invalid(s);
      }
      case 'mgmt_menu': {
        if (n === '0') return this.#choice(userId, username);
        const group = s.data.groups[Number(n) - 1];
        if (!group) return this.#invalid(s);
        return this.#openGroup(userId, username, group);
      }
      case 'mgmt_guide_device': {
        if (n === '0') return this.#menu(userId, username);
        if (n === '1') return this.#showGuide(userId, username, 'iphone');
        if (n === '2') return this.#showGuide(userId, username, 'android');
        return this.#invalid(s);
      }
      case 'mgmt_guide': {
        const device = s.data.device ?? 'iphone';
        const total = this.#guide()[device]?.steps?.length ?? 0;
        const i = s.data.guideIndex ?? 0;
        if (['khong lam duoc', 'khong duoc', 'bi loi', 'gap loi'].includes(n)) {
          return this.#showTroubleshooting(userId, username);
        }
        if (n === 'xem het') return this.#showGuideAll(userId, username, device);
        if (['tiep', 'tiep tuc', 'xong', '1'].includes(n)) {
          if (i + 1 < total) return this.#showGuide(userId, username, device, i + 1);
          return this.#set(userId, 'mgmt_guide_all', { username, device }, [
            'BẠN ĐÃ ĐI HẾT CÁC BƯỚC', '',
            'Bạn mở Locket kiểm tra xem đã có Gold chưa nhé.', '',
            '1. Tôi đã cài xong, thấy Gold rồi',
            '2. Tôi chưa thấy Gold, cần hỗ trợ',
            '3. Xem lại từng bước từ đầu', '',
            'Gửi menu để quay lại menu chính',
          ].join('\n'));
        }
        if (n === '0') {
          if (i > 0) return this.#showGuide(userId, username, device, i - 1);
          return this.#menu(userId, username);
        }
        return this.#invalid(s);
      }
      case 'mgmt_guide_all': {
        const device = s.data.device ?? 'iphone';
        if (n === '0') return this.#menu(userId, username);
        if (n === '1') return this.#choice(userId, username,
          'BẠN ĐÃ HOÀN THÀNH HƯỚNG DẪN\n\nĐã ghi nhận bạn xác nhận cài xong. Bạn mở Locket kiểm tra Gold nhé.');
        if (n === '2') return this.#showTroubleshooting(userId, username);
        if (n === '3') return this.#showGuide(userId, username, device, 0);
        return this.#invalid(s);
      }
      default:
        return this.#dispatchFeature(userId, s, n, text, event);
    }
  }

  #invalid(s) {
    return ['Chưa sao đâu, mình chưa hiểu ý bạn. Bạn gõ số của mục bạn muốn chọn rồi gửi nhé. Ví dụ: gõ 1. Không hiểu thì gõ: trợ giúp. Muốn bắt đầu lại, bạn gửi: start. Quay lại menu chính, bạn gửi: menu', s.lastPrompt];
  }

  /** "Trợ giúp" / "không hiểu" inside management: simple explanation of
   *  the current screen + re-show it + offer a human. State unchanged. */
  #help(s) {
    return [
      'Đừng lo, mình giải thích chậm lại nhé.',
      '',
      'Bạn chỉ cần gõ số của mục bạn muốn chọn rồi gửi. Ví dụ: gõ 1 là chọn mục đầu tiên.',
      'Muốn bắt đầu lại, bạn gửi: start. Quay lại menu chính, bạn gửi: menu.',
      '',
      'Vẫn chưa hiểu? Gõ: hỗ trợ — sẽ có người thật giúp bạn.',
      s.lastPrompt,
    ];
  }

  #guideDevice(userId, username) {
    // iOS only (owner decision 2026-12-16): go straight to the iPhone guide.
    return this.#showGuide(userId, username, 'iphone');
  }
  #showGuide(userId, username, device, index = 0) {
    const guide = this.#guide();
    if (device === 'android' && !guide.android) {
      return this.#menu(userId, username, ANDROID_GUIDE_MISSING);
    }
    const g = guide[device];
    if (!g?.steps?.length) {
      return this.#menu(userId, username, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    }
    const total = g.steps.length;
    const i = Math.min(Math.max(index, 0), total - 1);
    const lines = [
      'CÀI GOLD TỪNG BƯỚC', '',
      `Tên Locket của bạn: ${username}`, '',
      `Bước ${i + 1} trong ${total} bước:`, '',
      g.steps[i], '',
      'Làm xong bước này thì gõ: tiếp',
      'Không làm được thì gõ: không làm được',
      'Muốn xem tất cả các bước một lần thì gõ: xem hết',
      '',
      'Gửi menu để quay lại menu chính',
    ];
    return this.#set(userId, 'mgmt_guide', { username, device, guideIndex: i }, lines.join('\n'));
  }
  #showGuideAll(userId, username, device) {
    const guide = this.#guide();
    const g = guide[device];
    if (!g?.steps?.length) {
      return this.#menu(userId, username, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    }
    const lines = ['HƯỚNG DẪN CÀI GOLD', '', g.title, '', `Tên Locket của bạn: ${username}`, ''];
    g.steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`, ''));
    lines.push('1. Tôi đã cài xong', '2. Tôi đang gặp lỗi', '3. Xem lại từng bước', '', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_guide_all', { username, device }, lines.join('\n'));
  }
  #showTroubleshooting(userId, username) {
    const t = this.#guide().troubleshooting;
    if (!t?.steps?.length) return this.#menu(userId, username, 'Hướng dẫn này đang được cập nhật. Vui lòng liên hệ hỗ trợ để nhận các bước phù hợp.');
    return this.#set(userId, 'mgmt_guide_all', { username, device: 'iphone' }, ['Đừng lo, mình xem cùng bạn nhé.', '', t.title, '', ...t.steps.flatMap((step, idx) => [`${idx + 1}. ${step}`, '']), 'Vẫn chưa được? Gõ: hỗ trợ', '', 'Gửi menu để quay lại menu chính'].join('\n'));
  }

  async #openGroup(userId, username, group) {
    if (!BOT_GROUPS.includes(group)) return this.#websiteScreen(userId, username);
    this.onUseGroup?.(userId, group);
    if (!this.#groupEnabled(group)) {
      return this.#menu(userId, username, 'Chức năng này đang tạm dừng. Bạn có thể dùng website nếu mục tương ứng còn hoạt động, hoặc liên hệ hỗ trợ.');
    }
    if (group === 'guide') return this.#guideDevice(userId, username);
    if (group === 'access-code') return this.#accessCodeConfirm(userId, username, 'menu');
    if (group === 'unsupported') return this.#menu(userId, username, UNSUPPORTED_TEXT);
    const g = await this.#guard(userId, username);
    if (g.error) return this.#choice(userId, username, g.error);
    const expiredNote = g.expired ? '\nQuyền chỉnh sửa hiện đã hết hạn. Bạn vẫn có thể xem thông tin được phép.' : '';
    switch (group) {
      case 'account': return this.#account(userId, username, expiredNote);
      case 'notes': return this.#notesList(userId, username, expiredNote);
      case 'frames': return this.#framesList(userId, username, expiredNote);
      case 'widget': return this.#widget(userId, username, expiredNote);
      case 'reaction': return this.#reaction(userId, username, expiredNote);
      case 'streak': return this.#streak(userId, username, expiredNote);
      case 'goldDate': return this.#goldDate(userId, username, expiredNote);
      case 'ai': return this.#ai(userId, username, expiredNote);
      case 'dns': return this.#dns(userId, username, expiredNote);
      case 'music': return this.#music(userId, username, expiredNote);
      case 'bonus': return this.#bonus(userId, username, expiredNote);
      default: return this.#menu(userId, username);
    }
  }

  // ---------- account ----------
  async #account(userId, username, expiredNote = '') {
    const a = await this.backend.getAccount({ zaloUserId: userId, username });
    const lines = [
      'THÔNG TIN LOCKET', '',
      `Tên Locket của bạn: ${a.username}`,
      `Gói: ${a.plan ?? 'Chưa có thông tin'}`,
      `Trạng thái Gold: ${a.active ? 'Đang hoạt động' : 'Chưa hoạt động hoặc đã hết hạn'}`,
    ];
    if (a.activatedAt) lines.push(`Kích hoạt: ${formatTimeVN(a.activatedAt)}`);
    lines.push(`Hết hạn Gold: ${a.expiresAt ? formatTimeVN(a.expiresAt) : 'Chưa có thông tin'}`);
    const left = this.#daysLeftText(a.expiresAt);
    lines.push(`Thời gian Gold còn lại: ${left ?? 'Chưa có thông tin'}`);
    if (a.accessExpiresAt) lines.push(`Hạn truy cập web: ${formatTimeVN(a.accessExpiresAt)}`);
    lines.push('Cá nhân hóa Locket (ghi chú, khung ảnh, Widget...) bạn làm trên website:',
      this.#siteUrl());
    return this.#accountQuickMenu(userId, username, lines.join('\n') + expiredNote);
  }

  /** Quick actions after account info (0 = back to the group menu, the
   *  same back target as every other feature screen). */
  async #accountQuickMenu(userId, username, infoText = null, prefixFrame = null) {
    const usernames = await this.#usernames(userId);
    const actions = [
      ['dns', 'Hồ sơ cài Gold (link để cài vào iPhone)'],
      ['ai', 'Cài khóa AI'],
      ['access-code', 'Xem lại mã truy cập web của tôi'],
      ['guide', 'Hướng dẫn cài Gold'],
    ];
    if (usernames.length > 1) actions.push(['switch', 'Đổi tên Locket']);
    const lines = [];
    if (infoText) lines.push(infoText, '');
    lines.push('BẠN MUỐN LÀM GÌ TIẾP THEO?', '',
      ...actions.map(([, label], i) => `${i + 1}. ${label}`), '',
      'Gửi menu để quay lại menu chính');
    this.#set(userId, 'mgmt_account_quick',
      { username, actions: actions.map(([id]) => id) }, lines.join('\n'));
    return prefixFrame ? [prefixFrame, lines.join('\n')] : [lines.join('\n')];
  }

  // ---------- notes ----------
  async #notesList(userId, username, prefix = '') {
    const { notes, pinned, max } = await this.backend.listNotes({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('GHI CHÚ', '', `Tên Locket của bạn: ${username}`,
      `Đang dùng: ${notes.length}/${max ?? NOTE_MAX_COUNT} ghi chú`,
      `Tối đa mỗi ghi chú: ${NOTE_MAX_CHARS} ký tự`, '',
      'Ghi chú ghim:',
      pinned?.text ?? 'Chưa đặt ghi chú ghim.');
    if (pinned?.text && (pinned.theme || pinned.snow !== undefined)) {
      lines.push(`Màu nền ghim: ${noteThemeLabel(pinned.theme)}` +
        (pinned.snow !== undefined ? ` — Tuyết rơi: ${pinned.snow ? 'Bật' : 'Tắt'}` : ''));
    }
    lines.push('');
    if (!notes.length) lines.push('Bạn chưa có ghi chú nào.', '');
    else {
      lines.push('Danh sách ghi chú:');
      notes.forEach((note, i) => lines.push(`${i + 1}. ${note.text}` +
        (note.theme ? ` (nền: ${noteThemeLabel(note.theme)})` : '')));
      lines.push('');
    }
    const actions = ['add', 'pinned-set'];
    if (pinned?.text) actions.push('pinned-delete', 'pinned-theme', 'pinned-snow');
    if (notes.length) actions.push('notes-snow', 'notes-clear');
    const labels = {
      add: 'Thêm ghi chú',
      'pinned-set': pinned?.text ? 'Đổi ghi chú ghim' : 'Thêm ghi chú ghim',
      'pinned-delete': 'Bỏ ghim',
      'pinned-theme': 'Đổi màu nền ghi chú ghim',
      'pinned-snow': 'Hiệu ứng tuyết rơi cho ghi chú ghim',
      'notes-snow': 'Hiệu ứng tuyết rơi cho ghi chú',
      'notes-clear': 'Xóa tất cả ghi chú',
    };
    actions.forEach((a, i) => lines.push(`${notes.length + i + 1}. ${labels[a]}`));
    lines.push('', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_notes',
      { username, notes, pinned: pinned ?? null, actions }, lines.join('\n'));
  }
  async #noteSelected(userId, username, note) {
    const t = ['CHI TIẾT GHI CHÚ', '', `Tên Locket của bạn: ${username}`, 'Nội dung:', note.text,
      ...(note.theme ? [`Màu nền: ${noteThemeLabel(note.theme)}`] : []), '',
      '1. Sửa nội dung', '2. Đặt làm ghi chú ghim', '3. Xóa ghi chú',
      '4. Đổi màu nền', '', 'Gửi menu để quay lại menu chính'].join('\n');
    return this.#set(userId, 'mgmt_note_item',
      { username, noteId: note.id, noteText: note.text, noteTheme: note.theme ?? null }, t);
  }

  // ---------- frames ----------
  async #framesList(userId, username, prefix = '') {
    const { frames, quota } = await this.backend.listFrames({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('KHUNG ẢNH PHOTOBOOTH', '', `Tên Locket của bạn: ${username}`, '');
    if (quota?.limits) {
      lines.push(`Đang dùng: ${quota.used ?? frames.length}/${quota.maxTotal} khung` +
        (quota.remaining !== undefined ? ` — còn thêm được ${quota.remaining} khung` : ''));
      [1, 2, 3, 4].forEach((shots) => {
        if (quota.limits[shots] !== undefined) {
          lines.push(`Khung ${shots} ô ảnh: ${frames.filter((f) => f.shots === shots).length}/${quota.limits[shots]}`);
        }
      });
      lines.push('');
    } else {
      lines.push('Hạn mức khung do hệ thống quy định theo từng loại số ô ảnh; ' +
        'nếu đã đầy, bot sẽ báo đúng lúc bạn thêm khung.', '');
    }
    if (!frames.length) lines.push('Bạn chưa thêm khung nào.', '');
    frames.forEach((f, i) => lines.push(
      `${i + 1}. ${f.name} — ${f.shots} ô ảnh — ảnh xem trước: ${f.hasPreview ? 'Đã có' : 'Chưa có'}`));
    if (frames.length) lines.push('');
    lines.push(`${frames.length + 1}. Thêm khung mới`);
    if (frames.length) lines.push(`${frames.length + 2}. Xóa tất cả khung`);
    lines.push('', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_frames', { username, frames }, lines.join('\n'));
  }

  async #downloadAttachment(userId, username, event, maxBytes = FRAME_MAX_DOWNLOAD_BYTES) {
    const att = event.attachment;
    const maxMb = Math.round(maxBytes / 1024 / 1024);
    if (!att?.url) return { error: 'Chưa nhận được tệp. Bạn chọn gửi dưới dạng tệp, rồi gửi lại tệp gốc.' };
    const check = validateAttachmentUrl(att.url, { allowedHosts: this.config.attachmentHosts ?? [] });
    if (!check.ok) return { error: check.error };
    if (att.size && att.size > maxBytes) {
      return { error: `Tệp có dung lượng ${(att.size / 1024 / 1024).toFixed(1)} MB, vượt giới hạn nhận ${maxMb} MB. Bạn giảm dung lượng hoặc chọn tệp khác.` };
    }
    if (!this.downloader) return { error: 'Bot hiện chưa nhận được tệp ở chức năng này. Bạn có thể dùng website nếu đã hỗ trợ tải tệp, hoặc liên hệ admin.' };
    let bytes;
    try {
      bytes = await this.downloader({ url: check.url, maxBytes });
    } catch { return { error: 'Chưa tải được tệp bạn gửi. Vui lòng gửi lại dưới dạng tệp hoặc thử lại sau.' }; }
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    if (buf.length > maxBytes) return { error: `Tệp vượt giới hạn nhận ${maxMb} MB. Bạn giảm dung lượng hoặc chọn tệp khác.` };
    return { bytes: buf };
  }

  // ---------- preferences screens ----------
  async #prefs(userId, username) {
    const { preferences } = await this.backend.getPreferences({ zaloUserId: userId, username });
    return preferences ?? {};
  }
  #prefLine(label, value) { return `${label}: ${value ?? 'Chưa đặt'}`; }

  async #widget(userId, username, prefix = '') {
    const p = await this.#prefs(userId, username);
    const fields = [
      ['widget_mode', 'Chế độ Widget', p.widget_mode],
      ['widget_theme', 'Màu Widget', p.widget_theme],
      ['birthday', 'Sinh nhật', p.birthday ? formatDateVN(p.birthday) : null],
      ['birthday_name', 'Tên hiển thị sinh nhật', p.birthday_name],
      ['love_date', 'Ngày yêu', p.love_date ? formatDateVN(p.love_date) : null],
      ['love_partner', 'Tên người yêu', p.love_partner],
      ['custom_event_date', 'Ngày sự kiện riêng', p.custom_event_date ? formatDateVN(p.custom_event_date) : null],
      ['custom_event_title', 'Tên sự kiện riêng', p.custom_event_title],
      ['tet_countdown', 'Đếm ngược Tết', p.tet_countdown === undefined ? null : (p.tet_countdown ? 'Bật' : 'Tắt')],
      ['count_preset', 'Kiểu đếm ngày', p.count_preset],
    ];
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('WIDGET — SINH NHẬT, NGÀY YÊU, ĐẾM NGÀY', '', `Tên Locket của bạn: ${username}`, '', 'Widget là phần hiển thị thêm trên Locket, ví dụ đếm ngày yêu hoặc sinh nhật.', 'Hiện tại đang đặt như sau:');
    fields.forEach(([, label, v], i) => lines.push(`${i + 1}. ${this.#prefLine(label, v)}`));
    lines.push('', `${fields.length + 1}. Đặt lại cài đặt hiển thị`, '', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_widget', { username, fields: fields.map(([f, l]) => ({ field: f, label: l })) }, lines.join('\n'));
  }

  async #reaction(userId, username, prefix = '') {
    const p = await this.#prefs(userId, username);
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('REACTION — BIỂU CẢM KHI THẢ TIM', '', `Tên Locket của bạn: ${username}`, '', 'Đây là biểu cảm hiện lên khi bạn thả tim cho bạn bè.',
      `Bộ biểu cảm hiện tại: ${p.reaction_preset ?? 'Chưa đặt'}`, '',
      'Chọn bộ biểu cảm bạn muốn dùng:');
    REACTION_PRESETS.forEach((r, i) => lines.push(`${i + 1}. ${r}`));
    lines.push(`${REACTION_PRESETS.length + 1}. Tự chọn emoji (4–6 emoji)`);
    lines.push('', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_reaction', { username }, lines.join('\n'));
  }

  async #streak(userId, username, prefix = '') {
    const p = await this.#prefs(userId, username);
    const labels = { hourglass_spinning: 'Đồng hồ cát chuyển động', hourglass: 'Đồng hồ cát', flame: 'Ngọn lửa' };
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('STREAK — CHUỖI NGÀY LIÊN TIẾP', '', `Tên Locket của bạn: ${username}`, '', 'Streak là số ngày liên tiếp bạn dùng Locket. Ở đây bạn đổi hình hiển thị của nó.',
      `Kiểu hiện tại: ${labels[p.streak_style] ?? p.streak_style ?? 'Chưa đặt'}`, '',
      'Chọn kiểu mới:');
    STREAK_STYLES.forEach((s, i) => lines.push(`${i + 1}. ${labels[s]}`));
    lines.push('', 'Thao tác này chỉ đổi hình hiển thị, không thay đổi số ngày Streak.', '', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_streak', { username }, lines.join('\n'));
  }

  async #savePreference(userId, username, field, value, label) {
    const backToGroup = (prefix) => field === 'reaction_preset'
      ? this.#reaction(userId, username, prefix)
      : field === 'streak_style'
        ? this.#streak(userId, username, prefix)
        : this.#widget(userId, username, prefix);
    const v = validatePreferenceField(field, value);
    if (!v.ok) return backToGroup(v.error);
    const g = await this.#guard(userId, username, { write: true });
    if (g.error) return backToGroup(g.error);
    await this.#prefs(userId, username); // fresh read before edit
    try {
      await this.backend.savePreferences({ zaloUserId: userId, username, fields: v.fields });
    } catch (e) { return backToGroup(this.#errorText(e, username)); }
    const after = await this.#prefs(userId, username); // read-back confirm
    this.#log('preferences.save', username);
    const shown = field.endsWith('date') || field === 'birthday'
      ? formatDateVN(after[field]) : (after[field] ?? 'Chưa đặt');
    return backToGroup(
      ['ĐÃ CẬP NHẬT', '', `Tên Locket của bạn: ${username}`, `Mục: ${label}`, `Giá trị mới: ${shown}`].join('\n'));
  }

  // ---------- gold date / ai / dns / music / bonus ----------
  async #goldDate(userId, username, prefix = '') {
    const { date } = await this.backend.getGoldDate({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('NGÀY THAM GIA GOLD', '', `Tên Locket của bạn: ${username}`,
      `Ngày đang hiển thị: ${date ? formatDateVN(date) : 'Chưa đặt'}`, '',
      'Đây là ngày hiển thị trên hồ sơ, không làm thay đổi thời hạn gói Gold.', '',
      '1. Đổi ngày hiển thị',
      ...(date ? ['2. Xóa ngày đang đặt'] : []), '',
      'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_gold_date', { username, date: date ?? null }, lines.join('\n'));
  }

  async #ai(userId, username, prefix = '') {
    const ai = await this.backend.getAiStatus({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('KHÓA AI CỦA BẠN', '', `Tên Locket của bạn: ${username}`, '', 'Khóa AI giúp bạn dùng các tính năng AI của Locket.',
      `Trạng thái: ${ai.configured ? 'Đã gắn khóa' : 'Chưa gắn khóa'}`, '',
      ...(ai.configured
        ? [ai.shared
          ? 'Bạn đang dùng khóa chung, hạn mức tính chung cho mọi người dùng khóa này.'
          : 'Hiện chưa có dữ liệu lượt dùng AI riêng cho tên Locket này.', '']
        : []),
      '1. Gắn hoặc đổi khóa AI trong bot');
    const aiActions = ['attach'];
    if (ai.configured) { aiActions.push('test'); lines.push(`${aiActions.length}. Kiểm tra khóa AI đang gắn`); }
    aiActions.push('guide'); lines.push(`${aiActions.length}. Hướng dẫn lấy khóa AI`);
    if (ai.configured) { aiActions.push('delete'); lines.push(`${aiActions.length}. Xóa khóa AI đang gắn`); }
    lines.push('', 'Gửi menu để quay lại menu chính', '',
      'Chỉ gửi khóa AI trong cuộc trò chuyện riêng này khi bot yêu cầu, và xóa tin chứa khóa sau khi gắn xong.');
    return this.#set(userId, 'mgmt_ai', { username, configured: ai.configured, actions: aiActions }, lines.join('\n'));
  }

  async #dns(userId, username, prefixFrame = null) {
    let status = null;
    try {
      const r = await this.backend.getDns({ zaloUserId: userId, username });
      status = r?.dnsUrl ? 'Đã có link cài đặt (chọn 1 để xem).' : 'Chưa có link cài đặt. Chọn 2 để tạo link mới.';
    } catch { status = null; } // status is a convenience, never block the screen
    const lines = ['HỒ SƠ CÀI GOLD', '', `Tên Locket của bạn: ${username}`, '', 'Hồ sơ cài Gold là link bạn bấm vào để cài Gold vào iPhone.',
      ...(status ? [`Trạng thái: ${status}`] : []), '',
      '1. Xem link cài đặt', '2. Tạo link cài đặt mới', '3. Hướng dẫn cài Gold', '', 'Gửi menu để quay lại menu chính'];
    // The prefix frame may contain the DNS link: keep it out of the
    // session prompt so an invalid reply never resends the link.
    this.#set(userId, 'mgmt_dns', { username }, lines.join('\n'));
    const frame = typeof prefixFrame === 'string' ? prefixFrame.trim() : prefixFrame;
    return frame ? [frame, lines.join('\n')] : [lines.join('\n')];
  }

  async #music(userId, username, prefix = '') {
    const m = await this.backend.getMusic({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('ĐĨA NHẠC', '', `Tên Locket của bạn: ${username}`,
      `Hiệu ứng: ${m.fx_enabled ? 'Bật' : 'Tắt'}`,
      `Âm thanh: ${m.audio_mode === 'preset' ? 'Nhạc có sẵn' : (m.audio_mode ?? 'Chưa có thông tin')}`,
      `Bản nhạc: ${m.preset ?? 'Chưa chọn'}`,
      `Ảnh đĩa nhạc: ${m.disc ? 'Đã có' : 'Chưa tải'}`,
      `Âm thanh riêng: ${m.audio ? 'Đã có' : 'Chưa tải'}`, '',
      '1. Bật hoặc tắt hiệu ứng', '2. Đổi chế độ âm thanh', '3. Chọn nhạc có sẵn',
      '4. Tải ảnh đĩa nhạc', '5. Tải âm thanh đĩa nhạc',
      '6. Xóa ảnh đĩa nhạc đang dùng', '7. Xóa âm thanh đang dùng',
      '', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_music', { username, music: m }, lines.join('\n'));
  }

  async #bonus(userId, username, prefix = '') {
    const { apps } = await this.backend.getBonusApps({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push('ỨNG DỤNG ĐI KÈM', '', `Tên Locket của bạn: ${username}`, '');
    BONUS_APPS.forEach((app, i) => {
      const v = apps?.[app.id];
      lines.push(`${i + 1}. ${app.label} — ${v === true ? 'Bật' : v === false ? 'Tắt' : 'Chưa có thông tin'}`);
    });
    lines.push('', 'Chọn ứng dụng để xem thông tin và thao tác được hỗ trợ.', '', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_bonus', { username, apps }, lines.join('\n'));
  }

  // ---------- feature dispatch ----------
  async #dispatchFeature(userId, s, n, text, event) {
    const { username } = s.data;
    const back = () => this.#menu(userId, username);
    switch (s.step) {
      // ----- notes -----
      case 'mgmt_notes': {
        if (n === '0') return back();
        const { notes, pinned } = s.data;
        const idx = Number(n);
        if (idx >= 1 && idx <= notes.length) return this.#noteSelected(userId, username, notes[idx - 1]);
        const action = (s.data.actions ?? [])[idx - notes.length - 1];
        if (action === 'add') {
          if (notes.length >= NOTE_MAX_COUNT) {
            return this.#notesList(userId, username,
              `Đã dùng đủ ${NOTE_MAX_COUNT} ghi chú. Bạn có thể sửa hoặc xóa một ghi chú trước khi thêm mới.`);
          }
          return this.#set(userId, 'mgmt_note_add', { username },
            ['THÊM GHI CHÚ', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi nội dung bạn muốn đặt.',
              `Giới hạn: ${NOTE_MAX_CHARS} ký tự.`, '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        if (action === 'pinned-set') {
          return this.#set(userId, 'mgmt_pinned_set', { username },
            ['ĐỔI GHI CHÚ GHIM', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi nội dung bạn muốn đặt.',
              `Giới hạn: ${NOTE_MAX_CHARS} ký tự.`, '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        if (action === 'pinned-delete' && pinned?.text) {
          const t = ['BỎ GHIM GHI CHÚ', '', `Tên Locket của bạn: ${username}`, 'Nội dung:', pinned.text, '',
            '1. Xác nhận', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_pinned_delete_confirm', { username }, t);
        }
        if (action === 'pinned-theme' && pinned?.text) {
          return this.#themePicker(userId, username, { target: 'pinned' });
        }
        if (action === 'pinned-snow' || action === 'notes-snow') {
          const target = action === 'pinned-snow' ? 'pinned' : 'notes';
          const currentSnow = target === 'pinned' ? pinned?.snow : notes.find((x) => x.snow !== undefined)?.snow;
          const t = ['HIỆU ỨNG TUYẾT RƠI', '', `Tên Locket của bạn: ${username}`,
            target === 'pinned' ? 'Áp dụng cho: ghi chú ghim' : 'Áp dụng cho: ghi chú',
            ...(currentSnow !== undefined ? [`Hiện tại: ${currentSnow ? 'Bật' : 'Tắt'}`] : []), '',
            '1. Bật tuyết rơi', '2. Tắt tuyết rơi', '', 'Gửi menu để quay lại menu chính'].join('\n');
          return this.#set(userId, 'mgmt_note_snow', { username, target }, t);
        }
        if (action === 'notes-clear' && notes.length) {
          const t = ['XÓA TẤT CẢ GHI CHÚ', '', `Tên Locket của bạn: ${username}`,
            `Số ghi chú sẽ xóa: ${notes.length}`, '',
            'Toàn bộ ghi chú sẽ bị xóa. Ghi chú ghim vẫn được giữ nguyên.',
            'Bot không có chức năng khôi phục thao tác này.', '',
            '1. Xác nhận xóa tất cả', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_notes_clear_confirm', { username, count: notes.length }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_note_theme': {
        if (n === '0') return this.#notesList(userId, username);
        const theme = NOTE_THEMES[Number(n) - 1];
        if (!theme) return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#notesList(userId, username, g.error);
        try {
          // Fresh read first; only the theme field changes.
          const fresh = await this.backend.listNotes({ zaloUserId: userId, username });
          if (s.data.target === 'pinned') {
            if (!fresh.pinned?.text) return this.#notesList(userId, username, 'Chưa có ghi chú ghim để đổi màu nền.');
            await this.backend.setPinned({ zaloUserId: userId, username,
              text: fresh.pinned.text, theme: theme.id });
            this.#log('pinned.theme', username);
          } else {
            const note = fresh.notes.find((x) => x.id === s.data.noteId);
            if (!note) return this.#notesList(userId, username, 'Không tìm thấy ghi chú này. Danh sách có thể đã thay đổi, bạn mở lại nhé.');
            await this.backend.updateNote({ zaloUserId: userId, username,
              id: note.id, text: note.text, theme: theme.id });
            this.#log('notes.theme', username);
          }
          const after = await this.backend.listNotes({ zaloUserId: userId, username });
          const applied = s.data.target === 'pinned'
            ? after.pinned?.theme : after.notes.find((x) => x.id === s.data.noteId)?.theme;
          return this.#notesList(userId, username, applied === theme.id
            ? `Đã đổi màu nền thành ${theme.label} cho tên Locket ${username}.`
            : 'Thay đổi đang được kiểm tra. Chưa thể xác nhận màu nền mới; bạn mở lại mục Ghi chú sau ít phút, chưa cần gửi lại thao tác.');
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_note_snow': {
        if (n === '0') return this.#notesList(userId, username);
        if (n !== '1' && n !== '2') return this.#invalid(s);
        const snow = n === '1';
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#notesList(userId, username, g.error);
        try {
          if (s.data.target === 'pinned') {
            await this.backend.setPinnedEffect({ zaloUserId: userId, username, snow });
            this.#log('pinned.effect', username);
          } else {
            await this.backend.setNotesEffect({ zaloUserId: userId, username, snow });
            this.#log('notes.effect', username);
          }
          const after = await this.backend.listNotes({ zaloUserId: userId, username });
          const shown = s.data.target === 'pinned'
            ? after.pinned?.snow
            : (after.notes.length && after.notes.every((x) => x.snow === snow) ? snow : undefined);
          const label = s.data.target === 'pinned' ? 'ghi chú ghim' : 'ghi chú';
          return this.#notesList(userId, username, shown === snow
            ? `Đã ${snow ? 'bật' : 'tắt'} hiệu ứng tuyết rơi cho ${label} của tên Locket ${username}.`
            : 'Thay đổi đang được kiểm tra. Chưa thể xác nhận hiệu ứng tuyết rơi; bạn mở lại mục Ghi chú sau ít phút, chưa cần gửi lại thao tác.');
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_notes_clear_confirm': {
        if (n === '0') return this.#notesList(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#notesList(userId, username, g.error);
        try {
          await this.backend.clearNotes({ zaloUserId: userId, username });
          this.#log('notes.clear', username);
          const after = await this.backend.listNotes({ zaloUserId: userId, username });
          return this.#notesList(userId, username, after.notes.length === 0
            ? `Đã xóa tất cả ghi chú của tên Locket ${username}. Ghi chú ghim vẫn được giữ nguyên.`
            : 'Thay đổi đang được kiểm tra. Chưa thể xác nhận đã xóa hết ghi chú; bạn mở lại mục Ghi chú sau ít phút, chưa cần gửi lại thao tác.');
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_note_add': case 'mgmt_pinned_set': case 'mgmt_note_edit': {
        const v = validateNoteText(text);
        if (!v.ok) return [v.error, s.lastPrompt];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#notesList(userId, username, g.error);
        try {
          if (s.step === 'mgmt_note_add') {
            const fresh = await this.backend.listNotes({ zaloUserId: userId, username });
            if (fresh.notes.length >= NOTE_MAX_COUNT) {
              return this.#notesList(userId, username, `Đã dùng đủ ${NOTE_MAX_COUNT} ghi chú. Bạn có thể sửa hoặc xóa một ghi chú trước khi thêm mới.`);
            }
            await this.backend.createNote({ zaloUserId: userId, username, text: v.text });
            this.#log('notes.create', username);
            return this.#notesList(userId, username, `Đã thêm ghi chú cho tên Locket ${username}.`);
          }
          if (s.step === 'mgmt_pinned_set') {
            await this.backend.setPinned({ zaloUserId: userId, username, text: v.text });
            this.#log('pinned.save', username);
            return this.#notesList(userId, username, `Đã đặt ghi chú ghim cho tên Locket ${username}.`);
          }
          await this.backend.updateNote({ zaloUserId: userId, username, id: s.data.noteId, text: v.text });
          this.#log('notes.update', username);
          return this.#notesList(userId, username, `Đã cập nhật nội dung ghi chú cho tên Locket ${username}.`);
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_note_item': {
        if (n === '0') return this.#notesList(userId, username);
        if (n === '1') {
          return this.#set(userId, 'mgmt_note_edit', { username, noteId: s.data.noteId },
            ['SỬA GHI CHÚ', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi nội dung bạn muốn đặt.',
              `Giới hạn: ${NOTE_MAX_CHARS} ký tự.`, '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        if (n === '2') {
          const g = await this.#guard(userId, username, { write: true });
          if (g.error) return this.#notesList(userId, username, g.error);
          try {
            await this.backend.setPinned({ zaloUserId: userId, username, text: s.data.noteText });
            this.#log('pinned.save', username);
            return this.#notesList(userId, username, `Đã đặt ghi chú ghim cho tên Locket ${username}.`);
          } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
        }
        if (n === '4') {
          return this.#themePicker(userId, username, { target: 'note', noteId: s.data.noteId });
        }
        if (n === '3') {
          const t = ['XÓA GHI CHÚ', '', `Tên Locket của bạn: ${username}`, 'Nội dung:', s.data.noteText, '',
            'Ghi chú sẽ bị xóa. Bot không có chức năng khôi phục thao tác này.', '',
            '1. Xác nhận', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_note_delete_confirm', { username, noteId: s.data.noteId, noteText: s.data.noteText }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_note_delete_confirm': case 'mgmt_pinned_delete_confirm': {
        if (n === '0') return this.#notesList(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#notesList(userId, username, g.error);
        try {
          if (s.step === 'mgmt_note_delete_confirm') {
            await this.backend.deleteNote({ zaloUserId: userId, username, id: s.data.noteId });
            this.#log('notes.delete', username);
            return this.#notesList(userId, username, `Đã xóa ghi chú của tên Locket ${username}.`);
          }
          await this.backend.deletePinned({ zaloUserId: userId, username });
          this.#log('pinned.delete', username);
          return this.#notesList(userId, username, `Đã bỏ ghim ghi chú của tên Locket ${username}.`);
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      // ----- frames -----
      case 'mgmt_frames': {
        if (n === '0') return back();
        const { frames } = s.data;
        const idx = Number(n);
        if (idx >= 1 && idx <= frames.length) {
          const f = frames[idx - 1];
          const t = ['CHI TIẾT KHUNG ẢNH', '', `Tên Locket của bạn: ${username}`,
            `Tên khung: ${f.name}`, `Số ô ảnh: ${f.shots}`,
            `Ảnh xem trước: ${f.hasPreview ? 'Đã có' : 'Chưa có'}`, '',
            '1. Đổi tên khung', '2. Thêm hoặc đổi ảnh xem trước', '3. Xóa khung', '', 'Gửi menu để quay lại menu chính'].join('\n');
          return this.#set(userId, 'mgmt_frame_item', { username, frameId: f.id, frameName: f.name, shots: f.shots }, t);
        }
        if (idx === frames.length + 2 && frames.length) {
          const t = ['XÓA TẤT CẢ KHUNG ẢNH', '', `Tên Locket của bạn: ${username}`,
            `Số khung sẽ xóa: ${frames.length}`, '',
            'Toàn bộ khung ảnh Photobooth của tên Locket này sẽ bị xóa.',
            'Bot không có chức năng khôi phục thao tác này.', '',
            '1. Xác nhận xóa tất cả', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_frames_clear_confirm', { username, count: frames.length }, t);
        }
        if (idx === frames.length + 1) {
          return this.#set(userId, 'mgmt_frame_name', { username },
            ['THÊM KHUNG — ĐẶT TÊN', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi tên khung bạn muốn đặt.',
              'Độ dài: 1–120 ký tự.', '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        return this.#invalid(s);
      }
      case 'mgmt_frames_clear_confirm': {
        if (n === '0') return this.#framesList(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          await this.backend.clearFrames({ zaloUserId: userId, username });
          this.#log('frames.clear', username);
          const after = await this.backend.listFrames({ zaloUserId: userId, username });
          return this.#framesList(userId, username, after.frames.length === 0
            ? `Đã xóa tất cả khung ảnh của tên Locket ${username}.`
            : 'Thay đổi đang được kiểm tra. Chưa thể xác nhận đã xóa hết khung; bạn mở lại mục Khung ảnh sau ít phút, chưa cần gửi lại thao tác.');
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_frame_name': {
        const name = text.trim();
        if (!name || name.length > 120) return ['Tên khung chưa hợp lệ. Vui lòng nhập từ 1 đến 120 ký tự.', s.lastPrompt];
        const t = ['THÊM KHUNG — CHỌN SỐ Ô ẢNH', '', `Tên khung: ${name}`, '',
          '1. Một ô ảnh', '2. Hai ô ảnh', '3. Ba ô ảnh', '4. Bốn ô ảnh', '', 'Gửi menu để quay lại menu chính'].join('\n');
        return this.#set(userId, 'mgmt_frame_shots', { username, name }, t);
      }
      case 'mgmt_frame_shots': {
        if (n === '0') return this.#framesList(userId, username);
        const shots = Number(n);
        if (![1, 2, 3, 4].includes(shots)) return this.#invalid(s);
        const t = [
          'THÊM KHUNG — GỬI TỆP', '',
          `Tên Locket của bạn: ${username}`,
          `Tên khung: ${s.data.name}`,
          `Số ô ảnh: ${shots}`, '',
          'Gửi tệp PNG gốc, kích thước 1080 × 1080 px.',
          'Các ô chụp ảnh cần trong suốt; phần viền và họa tiết giữ nguyên thiết kế.', '',
          'Chọn gửi dưới dạng tệp để giữ chất lượng và độ trong suốt.',
          'Bot sẽ kiểm tra tệp trước khi lưu.', '',
          'Gửi menu để quay lại menu chính.',
        ].join('\n');
        return this.#set(userId, 'mgmt_frame_file', { username, name: s.data.name, shots }, t);
      }
      case 'mgmt_frame_file': {
        const dl = await this.#downloadAttachment(userId, username, event);
        if (dl.error) return [dl.error, s.lastPrompt];
        const v = validateFrameImage(dl.bytes, { name: s.data.name, shots: s.data.shots });
        if (!v.ok) return [v.error, 'Bạn gửi lại tệp đúng yêu cầu, hoặc gửi menu để quay lại menu chính.'];
        const t = [
          'KIỂM TRA KHUNG TRƯỚC KHI LƯU', '',
          `Tên Locket của bạn: ${username}`,
          `Tên khung: ${s.data.name}`,
          `Số ô ảnh: ${s.data.shots}`,
          `Kích thước: ${v.info.width} × ${v.info.height} px`,
          `Dung lượng tệp: ${(v.fileBytes / 1024).toFixed(1)} KB`,
          'Kiểm tra định dạng: đạt',
          'Độ trong suốt: đạt', '',
          '1. Lưu khung', 'Gửi menu để quay lại menu chính',
        ].join('\n');
        return this.#set(userId, 'mgmt_frame_confirm',
          { username, name: s.data.name, shots: s.data.shots, bytes: dl.bytes }, t);
      }
      case 'mgmt_frame_confirm': {
        if (n === '0') return this.#framesList(userId, username, 'Đã dừng thêm khung. Chưa có khung mới nào được lưu.');
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          const { frame } = await this.backend.uploadFrame({
            zaloUserId: userId, username, name: s.data.name, shots: s.data.shots,
            imageBase64: Buffer.from(s.data.bytes).toString('base64'),
          });
          this.#log('frames.upload', username);
          const t = ['ĐÃ LƯU KHUNG', '', `Tên Locket của bạn: ${username}`,
            `Tên khung: ${frame.name}`, `Số ô ảnh: ${frame.shots}`, '',
            'Bạn có muốn thêm ảnh xem trước cho khung này?', '',
            '1. Thêm ảnh xem trước', '0. Về danh sách khung'].join('\n');
          return this.#set(userId, 'mgmt_frame_preview_offer', { username, frameId: frame.id, frameName: frame.name }, t);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_frame_preview_offer': {
        if (n === '0') return this.#framesList(userId, username);
        if (n === '1') return this.#awaitPreview(userId, username, s.data.frameId, s.data.frameName);
        return this.#invalid(s);
      }
      case 'mgmt_frame_preview_file': {
        const dl = await this.#downloadAttachment(userId, username, event);
        if (dl.error) return [dl.error, s.lastPrompt];
        const v = validatePreviewImage(dl.bytes);
        if (!v.ok) return [v.error, 'Bạn gửi lại ảnh đúng yêu cầu, hoặc gửi menu để quay lại menu chính.'];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          const r = await this.backend.uploadFramePreview({
            zaloUserId: userId, username, id: s.data.frameId,
            previewImageBase64: Buffer.from(dl.bytes).toString('base64'),
          });
          this.#log('frames.preview', username);
          return this.#framesList(userId, username, r.previewWarning
            ? `Chưa lưu được ảnh xem trước. Khung “${s.data.frameName}” đã lưu vẫn được giữ lại. Bạn có thể thử lại bước ảnh xem trước.`
            : `Đã lưu ảnh xem trước cho khung “${s.data.frameName}”.`);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_frame_item': {
        if (n === '0') return this.#framesList(userId, username);
        if (n === '1') {
          return this.#set(userId, 'mgmt_frame_rename', { username, frameId: s.data.frameId, frameName: s.data.frameName },
            `Gửi tên mới cho khung “${s.data.frameName}” của tên Locket ${username}. Gửi menu để quay lại menu chính.`);
        }
        if (n === '2') return this.#awaitPreview(userId, username, s.data.frameId, s.data.frameName);
        if (n === '3') {
          const t = [`Bạn muốn xóa khung “${s.data.frameName}” của tên Locket ${username}? Bot không có chức năng khôi phục khung đã xóa.`,
            '', '1. Xác nhận', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_frame_delete_confirm', { username, frameId: s.data.frameId, frameName: s.data.frameName }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_frame_rename': {
        const name = text.trim();
        if (!name || name.length > 120) return ['Tên khung chưa hợp lệ. Vui lòng nhập từ 1 đến 120 ký tự.', s.lastPrompt];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          await this.backend.updateFrame({ zaloUserId: userId, username, id: s.data.frameId, name });
          this.#log('frames.update', username);
          return this.#framesList(userId, username, `Đã đổi tên khung thành “${name}” cho tên Locket ${username}.`);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_frame_delete_confirm': {
        if (n === '0') return this.#framesList(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          await this.backend.deleteFrame({ zaloUserId: userId, username, id: s.data.frameId });
          this.#log('frames.delete', username);
          return this.#framesList(userId, username, `Đã xóa khung “${s.data.frameName}” của tên Locket ${username}.`);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      // ----- widget / reaction / streak -----
      case 'mgmt_widget': {
        if (n === '0') return back();
        const idx = Number(n);
        if (idx === s.data.fields.length + 1) {
          const t = ['ĐẶT LẠI CÀI ĐẶT HIỂN THỊ', '', `Tên Locket của bạn: ${username}`, '',
            'Thao tác này đưa Widget, Reaction và Streak về mặc định.',
            'Các giá trị đã tùy chỉnh sẽ bị thay thế. Bot không có chức năng khôi phục thao tác này.', '',
            '1. Xác nhận đặt lại cả ba nhóm', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_prefs_reset_confirm', { username }, t);
        }
        const f = s.data.fields[idx - 1];
        if (!f) return this.#invalid(s);
        const enums = { widget_mode: WIDGET_MODES, widget_theme: WIDGET_THEMES, count_preset: COUNT_PRESETS };
        if (enums[f.field]) {
          const lines = [f.label.toUpperCase(), '', `Tên Locket của bạn: ${username}`, '', 'Chọn giá trị mới:'];
          enums[f.field].forEach((v, i) => lines.push(`${i + 1}. ${v}`));
          lines.push('', 'Gửi menu để quay lại menu chính');
          return this.#set(userId, 'mgmt_pref_enum', { username, field: f.field, label: f.label, options: enums[f.field] }, lines.join('\n'));
        }
        if (f.field === 'tet_countdown') {
          const t = ['ĐẾM NGƯỢC TẾT', '', `Tên Locket của bạn: ${username}`, '', '1. Bật', '2. Tắt', '', 'Gửi menu để quay lại menu chính'].join('\n');
          return this.#set(userId, 'mgmt_pref_bool', { username, field: f.field, label: f.label }, t);
        }
        const isDate = ['birthday', 'love_date', 'custom_event_date'].includes(f.field);
        return this.#set(userId, 'mgmt_pref_input', { username, field: f.field, label: f.label },
          isDate
            ? [f.label.toUpperCase(), '', `Tên Locket của bạn: ${username}`, '',
                'Gửi ngày theo mẫu ngày/tháng/năm.',
                'Ví dụ: 14/02/2024.', '',
                'Gửi menu để quay lại menu chính.'].join('\n')
            : [f.label.toUpperCase(), '', `Tên Locket của bạn: ${username}`, '',
                'Gửi nội dung mới, tối đa 200 ký tự.', '',
                'Gửi menu để quay lại menu chính.'].join('\n'));
      }
      case 'mgmt_pref_enum': {
        if (n === '0') return this.#widget(userId, username);
        const value = s.data.options[Number(n) - 1];
        if (!value) return this.#invalid(s);
        return this.#savePreference(userId, username, s.data.field, value, s.data.label);
      }
      case 'mgmt_pref_bool': {
        if (n === '0') return this.#widget(userId, username);
        if (n !== '1' && n !== '2') return this.#invalid(s);
        return this.#savePreference(userId, username, s.data.field, n === '1', s.data.label);
      }
      case 'mgmt_pref_input': {
        const v = validatePreferenceField(s.data.field, text.trim());
        if (!v.ok) return [v.error, s.lastPrompt];
        return this.#savePreference(userId, username, s.data.field, text.trim(), s.data.label);
      }
      case 'mgmt_prefs_reset_confirm': {
        if (n === '0') return this.#widget(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#menu(userId, username, g.error);
        if (typeof this.backend.resetPreferences !== 'function') {
          return this.#menu(userId, username, 'Chức năng này hiện chưa khả dụng. Bạn có thể liên hệ hỗ trợ; bot chưa thực hiện thay đổi nào.');
        }
        try {
          await this.backend.resetPreferences({ zaloUserId: userId, username });
          this.#log('preferences.reset', username);
          return this.#menu(userId, username, `Đã đưa Widget, Reaction và Streak của tên Locket ${username} về mặc định.`);
        } catch (e) { return this.#menu(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_reaction': {
        if (n === '0') return back();
        if (Number(n) === REACTION_PRESETS.length + 1) {
          return this.#set(userId, 'mgmt_reaction_custom', { username },
            ['REACTION TỰ CHỌN EMOJI', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi 4–6 emoji, mỗi emoji cách nhau một khoảng trắng.',
              'Ví dụ: ❤️ 😍 🔥 ✨', '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        const value = REACTION_PRESETS[Number(n) - 1];
        if (!value) return this.#invalid(s);
        return this.#savePreference(userId, username, 'reaction_preset', value, 'bộ biểu cảm');
      }
      case 'mgmt_reaction_custom': {
        const v = validateEmojiSet(text);
        if (!v.ok) return [v.error, s.lastPrompt];
        return this.#savePreference(userId, username, 'reaction_preset', v.value, 'bộ biểu cảm');
      }
      case 'mgmt_streak': {
        if (n === '0') return back();
        const value = STREAK_STYLES[Number(n) - 1];
        if (!value) return this.#invalid(s);
        return this.#savePreference(userId, username, 'streak_style', value, 'kiểu hiển thị Streak');
      }
      // ----- gold date -----
      case 'mgmt_gold_date': {
        if (n === '0') return back();
        if (n === '1') {
          return this.#set(userId, 'mgmt_gold_date_input', { username },
            ['NGÀY THAM GIA GOLD', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi ngày theo mẫu ngày/tháng/năm.',
              'Ví dụ: 14/02/2024.', '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        if (n === '2') {
          const t = [`Xóa ngày tham gia Gold đang đặt cho tên Locket ${username}?`,
            '', '1. Xác nhận', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_gold_date_reset_confirm', { username }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_gold_date_input': {
        const p = parseDateVN(text);
        if (!p.ok) return [p.error, s.lastPrompt];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#goldDate(userId, username, g.error);
        try {
          await this.backend.saveGoldDate({ zaloUserId: userId, username, date: p.iso });
          const after = await this.backend.getGoldDate({ zaloUserId: userId, username });
          this.#log('gold.save', username);
          return this.#goldDate(userId, username,
            `Đã cập nhật ngày tham gia Gold của tên Locket ${username} thành ${after.date ? formatDateVN(after.date) : 'Chưa đặt'}.`);
        } catch (e) { return this.#goldDate(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_gold_date_reset_confirm': {
        if (n === '0') return this.#goldDate(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#goldDate(userId, username, g.error);
        try {
          await this.backend.resetGoldDate({ zaloUserId: userId, username });
          this.#log('gold.reset', username);
          return this.#goldDate(userId, username, `Đã xóa ngày tham gia Gold đang đặt cho tên Locket ${username}.`);
        } catch (e) { return this.#goldDate(userId, username, this.#errorText(e, username)); }
      }
      // ----- ai -----
      case 'mgmt_ai': {
        if (n === '0') return back();
        const aiAction = (s.data.actions ?? [])[Number(n) - 1];
        if (aiAction === 'attach') {
          const t = ['GẮN KHÓA AI TRONG BOT', '', `Tên Locket của bạn: ${username}`, '',
            'Lưu ý trước khi gửi khóa:',
            '- Khóa bạn gửi sẽ nằm trong lịch sử cuộc trò chuyện Zalo này.',
            '- Chỉ gửi khóa trong cuộc trò chuyện riêng này, không gửi ở nơi khác.',
            '- Sau khi gắn xong, bạn nên xóa tin nhắn chứa khóa.',
            '- Bot không hiển thị lại khóa và không lưu khóa trong bot.', '',
            '1. Tôi hiểu, tiếp tục gắn khóa', 'Gửi menu để quay lại menu chính'].join('\n');
          return this.#set(userId, 'mgmt_ai_attach_warn', { username }, t);
        }
        if (aiAction === 'test') {
          const g = await this.#guard(userId, username, { write: true });
          if (g.error) return this.#ai(userId, username, g.error);
          try {
            const r = await this.backend.testAiKey({ zaloUserId: userId, username });
            this.#log('ai.test', username);
            return this.#ai(userId, username, r.valid === true
              ? `Khóa AI của tên Locket ${username} đang hoạt động tốt.`
              : r.valid === false
                ? `Khóa AI của tên Locket ${username} chưa hoạt động. Bạn gắn lại khóa khác hoặc liên hệ hỗ trợ nhé.`
                : 'Chưa xác định được trạng thái khóa AI. Bạn thử kiểm tra lại sau ít phút nhé.');
          } catch (e) { return this.#ai(userId, username, this.#errorText(e, username)); }
        }
        if (aiAction === 'guide') {
          const lines = [
            'HƯỚNG DẪN LẤY KHÓA AI', '',
            `Tên Locket của bạn: ${username}`, '',
          ];
          const aiGuide = this.#guide().ai;
          if (aiGuide?.steps?.length) {
            aiGuide.steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`));
          }
          lines.push('', 'Có khóa rồi, bạn quay lại mục 1 để gắn khóa ngay trong bot.');
          return this.#ai(userId, username, lines.join('\n'));
        }
        if (aiAction === 'delete') {
          const t = ['XÓA KHÓA AI', '', `Tên Locket của bạn: ${username}`, '',
            'AI có thể không dùng được cho đến khi bạn gắn khóa mới.', '',
            '1. Xác nhận xóa khóa', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_ai_delete_confirm', { username }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_ai_attach_warn': {
        if (n === '0') return this.#ai(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#ai(userId, username, g.error);
        const t = ['GẮN KHÓA AI — CHỌN CÁCH GỬI', '', `Tên Locket của bạn: ${username}`, '',
          '1. Gửi Account ID rồi Token (hai tin nhắn)',
          '2. Gửi khóa dạng raw (một tin nhắn)', '',
          'Gửi menu để quay lại menu chính'].join('\n');
        return this.#set(userId, 'mgmt_ai_attach_form', { username }, t);
      }
      case 'mgmt_ai_attach_form': {
        if (n === '0') return this.#ai(userId, username);
        if (n === '1') {
          return this.#set(userId, 'mgmt_ai_attach_account', { username },
            ['GẮN KHÓA AI — ACCOUNT ID', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi Account ID (32 ký tự gồm chữ a–f và số).', '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        if (n === '2') {
          return this.#set(userId, 'mgmt_ai_attach_raw', { username },
            ['GẮN KHÓA AI — KHÓA RAW', '', `Tên Locket của bạn: ${username}`, '',
              'Gửi khóa dạng raw trong một tin nhắn, không kèm chữ khác.', '',
              'Gửi menu để quay lại menu chính.'].join('\n'));
        }
        return this.#invalid(s);
      }
      case 'mgmt_ai_attach_account': {
        const v = validateAiAccountId(text);
        if (!v.ok) return [v.error, s.lastPrompt];
        return this.#set(userId, 'mgmt_ai_attach_token', { username, accountId: v.value },
          ['GẮN KHÓA AI — TOKEN', '', `Tên Locket của bạn: ${username}`,
            `Account ID: ••••${v.value.slice(-4)}`, '',
            'Gửi Token trong một tin nhắn, không kèm chữ khác.', '',
            'Gửi menu để quay lại menu chính.'].join('\n'));
      }
      case 'mgmt_ai_attach_token': case 'mgmt_ai_attach_raw': {
        const v = s.step === 'mgmt_ai_attach_token' ? validateAiToken(text) : validateAiRawKey(text);
        if (!v.ok) return [v.error, s.lastPrompt];
        const input = s.step === 'mgmt_ai_attach_token'
          ? { account_id: s.data.accountId, token: v.value } : { raw: v.value };
        const t = ['XÁC NHẬN GẮN KHÓA AI', '', `Tên Locket của bạn: ${username}`,
          `Khóa sẽ gắn: ${maskAiKeyLabel(input)}`, '',
          'Khóa cũ (nếu có) sẽ được thay bằng khóa này.',
          'Bot không hiển thị lại khóa. Sau khi gắn xong, bạn nên xóa các tin nhắn chứa khóa.', '',
          '1. Xác nhận gắn khóa', '0. Hủy gắn khóa'].join('\n');
        // Key held in in-memory session only until confirm/cancel/expiry.
        return this.#set(userId, 'mgmt_ai_attach_confirm', { username, aiInput: input }, t);
      }
      case 'mgmt_ai_attach_confirm': {
        if (n === '0') return this.#ai(userId, username, 'Đã hủy gắn khóa AI. Chưa có thay đổi nào được lưu.');
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#ai(userId, username, g.error);
        try {
          const r = await this.backend.saveAiKey({ zaloUserId: userId, username, ...s.data.aiInput });
          this.#log('ai.save', username); // action only, never key material
          const after = await this.backend.getAiStatus({ zaloUserId: userId, username }).catch(() => null);
          const configured = after ? after.configured : r.configured;
          return this.#ai(userId, username, configured
            ? `Đã gắn khóa AI cho tên Locket ${username}. Bạn xóa các tin nhắn chứa khóa trong cuộc trò chuyện này nhé.`
            : 'Thay đổi đang được kiểm tra. Chưa thể xác nhận đã gắn khóa; bạn mở lại mục AI sau ít phút, chưa cần gửi lại khóa.');
        } catch (e) { return this.#ai(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_ai_delete_confirm': {
        if (n === '0') return this.#ai(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#ai(userId, username, g.error);
        try {
          await this.backend.deleteAiKey({ zaloUserId: userId, username });
          this.#log('ai.delete', username);
          return this.#ai(userId, username, `Đã xóa khóa AI đang gắn cho tên Locket ${username}.`);
        } catch (e) { return this.#ai(userId, username, this.#errorText(e, username)); }
      }
      // ----- dns -----
      case 'mgmt_dns': {
        if (n === '0') return back();
        if (n === '3') return this.#guideDevice(userId, username);
        if (n === '1') {
          const g = await this.#guard(userId, username);
          if (g.error) { this.#clear(userId); return [g.error]; }
          try {
            const { dnsUrl } = await this.backend.getDns({ zaloUserId: userId, username });
            this.#log('dns.get', username); // never log the URL itself
            return this.#dns(userId, username, dnsUrl
              ? ['LINK CÀI GOLD CỦA BẠN', '', `Tên Locket của bạn: ${username}`, '', dnsUrl, '',
                  'Giữ riêng liên kết này. Chọn Hướng dẫn cài Gold nếu bạn cần xem từng bước.'].join('\n')
              : `Chưa tìm thấy link cài đặt cho tên Locket ${username}. Vui lòng liên hệ hỗ trợ để kiểm tra.`);
          } catch (e) { return this.#dns(userId, username, this.#errorText(e, username)); }
        }
        if (n === '2') {
          const t = [
            'TẠO LINK CÀI ĐẶT MỚI', '',
            `Tên Locket của bạn: ${username}`, '',
            'Bạn sẽ nhận một link cài đặt mới.',
            'Chưa xác định được tác động đến hồ sơ cũ. Bạn nên liên hệ hỗ trợ trước khi tạo lại.',
            'Sau khi tạo, hãy xem lại hướng dẫn cài đặt được gửi kèm.', '',
            '1. Xác nhận tạo link mới', '0. Giữ nguyên',
          ].join('\n');
          return this.#set(userId, 'mgmt_dns_rotate_confirm', { username }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_dns_rotate_confirm': {
        if (n === '0') return this.#dns(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#dns(userId, username, g.error);
        try {
          const { dnsUrl } = await this.backend.rotateDns({ zaloUserId: userId, username });
          this.#log('dns.rotate', username);
          return this.#dns(userId, username,
            ['LINK CÀI GOLD CỦA BẠN', '', `Tên Locket của bạn: ${username}`, '',
              `Đã tạo link cài đặt mới cho tên Locket ${username}:`, dnsUrl, '',
              'Giữ riêng liên kết này. Chọn Hướng dẫn cài Gold để xem hướng dẫn cài lại.'].join('\n'));
        } catch (e) { return this.#dns(userId, username, this.#errorText(e, username)); }
      }
      // ----- music -----
      case 'mgmt_music': {
        if (n === '0') return back();
        if (n === '4' || n === '5') {
          const kind = n === '4' ? 'disc' : 'audio';
          const t = [
            kind === 'disc' ? 'TẢI ẢNH ĐĨA NHẠC' : 'TẢI ÂM THANH ĐĨA NHẠC', '',
            `Tên Locket của bạn: ${username}`, '',
            kind === 'disc'
              ? 'Gửi ảnh JPG, PNG, WEBP hoặc GIF dưới dạng tệp, tối đa 4 MB.'
              : 'Gửi tệp MP3, M4A, AAC, OGG hoặc WAV dưới dạng tệp, tối đa 4 MB.',
            'Bot kiểm tra định dạng và dung lượng trước khi gửi.',
            'Lưu ý: giới hạn của hệ thống và việc hiển thị trong Locket chưa được xác minh đầy đủ; ' +
              'bot chỉ báo đã nhận khi hệ thống xác nhận, không hứa chắc hiển thị.', '',
            'Gửi menu để quay lại menu chính.',
          ].join('\n');
          return this.#set(userId, 'mgmt_music_file', { username, kind }, t);
        }
        if (n === '6' || n === '7') {
          const kind = n === '6' ? 'disc' : 'audio';
          const t = [kind === 'disc' ? 'XÓA ẢNH ĐĨA NHẠC' : 'XÓA ÂM THANH ĐĨA NHẠC', '',
            `Tên Locket của bạn: ${username}`, '',
            kind === 'disc'
              ? 'Ảnh đĩa nhạc đang dùng sẽ bị gỡ khỏi đĩa nhạc.'
              : 'Âm thanh đang dùng sẽ bị gỡ khỏi đĩa nhạc.',
            'Bot không có chức năng khôi phục thao tác này.', '',
            '1. Xác nhận', '0. Giữ nguyên'].join('\n');
          return this.#set(userId, 'mgmt_music_reset_confirm', { username, kind }, t);
        }
        if (n === '1') return this.#saveMusic(userId, username, { fx_enabled: !s.data.music.fx_enabled }, 'hiệu ứng đĩa nhạc');
        if (n === '2') {
          const lines = ['CHẾ ĐỘ ÂM THANH', '', `Tên Locket của bạn: ${username}`, '', 'Chọn giá trị mới:'];
          MUSIC_AUDIO_MODES.forEach((m, i) => lines.push(`${i + 1}. ${m === 'preset' ? 'Nhạc có sẵn' : m}`));
          lines.push('', 'Gửi menu để quay lại menu chính');
          return this.#set(userId, 'mgmt_music_mode', { username, music: s.data.music }, lines.join('\n'));
        }
        if (n === '3') {
          const lines = ['CHỌN NHẠC CÓ SẴN', '', `Tên Locket của bạn: ${username}`, '', 'Chọn bản nhạc bạn muốn dùng:'];
          MUSIC_PRESETS.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
          lines.push('', 'Gửi menu để quay lại menu chính');
          return this.#set(userId, 'mgmt_music_preset', { username, music: s.data.music }, lines.join('\n'));
        }
        return this.#invalid(s);
      }
      case 'mgmt_music_mode': {
        if (n === '0') return this.#music(userId, username);
        const mode = MUSIC_AUDIO_MODES[Number(n) - 1];
        if (!mode) return this.#invalid(s);
        if (mode === 'preset' && !s.data.music.preset) {
          const lines = ['Chế độ này cần một bản nhạc có sẵn. Hãy chọn bản nhạc bên dưới để tiếp tục.', ''];
          MUSIC_PRESETS.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
          lines.push('', 'Gửi menu để quay lại menu chính');
          return this.#set(userId, 'mgmt_music_preset', { username, music: s.data.music, withMode: true }, lines.join('\n'));
        }
        return this.#saveMusic(userId, username, { audio_mode: mode }, 'chế độ âm thanh đĩa nhạc');
      }
      case 'mgmt_music_preset': {
        if (n === '0') return this.#music(userId, username);
        const preset = MUSIC_PRESETS[Number(n) - 1];
        if (!preset) return this.#invalid(s);
        const fields = s.data.withMode ? { audio_mode: 'preset', preset } : { preset };
        return this.#saveMusic(userId, username, fields, 'bản nhạc đĩa nhạc');
      }
      case 'mgmt_music_file': {
        const dl = await this.#downloadAttachment(userId, username, event, MUSIC_UPLOAD_MAX_BYTES);
        if (dl.error) return [dl.error, s.lastPrompt];
        const v = validateMusicFile(dl.bytes, s.data.kind);
        if (!v.ok) return [v.error, 'Bạn gửi lại tệp đúng yêu cầu, hoặc gửi menu để quay lại menu chính.'];
        const t = [
          'KIỂM TRA TỆP TRƯỚC KHI GỬI', '',
          `Tên Locket của bạn: ${username}`,
          `Loại tệp: ${s.data.kind === 'disc' ? 'Ảnh đĩa nhạc' : 'Âm thanh đĩa nhạc'}`,
          `Định dạng: ${v.format}`,
          `Dung lượng: ${(dl.bytes.length / 1024).toFixed(1)} KB`,
          'Kiểm tra định dạng: đạt', '',
          'Hệ thống chưa xác minh đầy đủ giới hạn và hiển thị trong Locket; ' +
            'nếu hệ thống từ chối, bot sẽ báo đúng như vậy.', '',
          '1. Gửi tệp', 'Gửi menu để quay lại menu chính',
        ].join('\n');
        return this.#set(userId, 'mgmt_music_file_confirm',
          { username, kind: s.data.kind, bytes: dl.bytes }, t);
      }
      case 'mgmt_music_file_confirm': {
        if (n === '0') return this.#music(userId, username, 'Đã dừng tải tệp. Chưa có tệp mới nào được gửi.');
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#music(userId, username, g.error);
        try {
          const fileBase64 = Buffer.from(s.data.bytes).toString('base64');
          if (s.data.kind === 'disc') {
            await this.backend.uploadMusicDisc({ zaloUserId: userId, username, fileBase64 });
            this.#log('music.disc', username);
          } else {
            await this.backend.uploadMusicAudio({ zaloUserId: userId, username, fileBase64 });
            this.#log('music.audio', username);
          }
          await this.backend.getMusic({ zaloUserId: userId, username }); // read-back state
          return this.#music(userId, username,
            `Hệ thống đã nhận ${s.data.kind === 'disc' ? 'ảnh' : 'âm thanh'} đĩa nhạc của tên Locket ${username}. ` +
            'Việc hiển thị trong Locket chưa được xác minh đầy đủ; bạn mở Locket kiểm tra giúp mình nhé.');
        } catch (e) { return this.#music(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_music_reset_confirm': {
        if (n === '0') return this.#music(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#music(userId, username, g.error);
        try {
          if (s.data.kind === 'disc') {
            await this.backend.resetMusicDisc({ zaloUserId: userId, username });
            this.#log('music.reset-disc', username);
          } else {
            await this.backend.resetMusicAudio({ zaloUserId: userId, username });
            this.#log('music.reset-audio', username);
          }
          await this.backend.getMusic({ zaloUserId: userId, username });
          return this.#music(userId, username,
            `Đã gỡ ${s.data.kind === 'disc' ? 'ảnh' : 'âm thanh'} đĩa nhạc đang dùng của tên Locket ${username}.`);
        } catch (e) { return this.#music(userId, username, this.#errorText(e, username)); }
      }
      // ----- bonus -----
      case 'mgmt_bonus': {
        if (n === '0') return back();
        const app = BONUS_APPS[Number(n) - 1];
        if (!app) return this.#invalid(s);
        // Reversible toggle: apply immediately, read back, report.
        const target = s.data.apps?.[app.id] !== true;
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#bonus(userId, username, g.error);
        try {
          await this.backend.setBonusApp({ zaloUserId: userId, username, app: app.id, enabled: target });
          const { apps } = await this.backend.getBonusApps({ zaloUserId: userId, username });
          this.#log('bonus.set', username);
          if (apps?.[app.id] !== target) {
            return this.#bonus(userId, username,
              `Thay đổi đang được kiểm tra. Chưa thể xác nhận trạng thái ${app.label} của tên Locket ${username}. Bạn có thể tải lại thông tin; chưa cần gửi lại thao tác.`);
          }
          return this.#bonus(userId, username,
            `Đã cập nhật ứng dụng ${app.label} cho tên Locket ${username}. Trạng thái: ${target ? 'Bật' : 'Tắt'}.`);
        } catch (e) { return this.#bonus(userId, username, this.#errorText(e, username)); }
      }
      default:
        return this.#menu(userId, username);
    }
  }

  #themePicker(userId, username, data) {
    const lines = ['ĐỔI MÀU NỀN GHI CHÚ', '', `Tên Locket của bạn: ${username}`,
      data.target === 'pinned' ? 'Áp dụng cho: ghi chú ghim' : 'Áp dụng cho: ghi chú đã chọn',
      '', 'Chọn màu nền:'];
    NOTE_THEMES.forEach((theme, i) => lines.push(`${i + 1}. ${theme.label}`));
    lines.push('', 'Gửi menu để quay lại menu chính');
    return this.#set(userId, 'mgmt_note_theme', { username, ...data }, lines.join('\n'));
  }

  #awaitPreview(userId, username, frameId, frameName) {
    const t = [
      'ẢNH XEM TRƯỚC CỦA KHUNG', '',
      `Tên Locket của bạn: ${username}`,
      `Tên khung: ${frameName}`, '',
      'Gửi ảnh PNG, JPG hoặc WEBP dưới dạng tệp.',
      'Đây là ảnh đại diện giúp bạn nhận biết khung trong danh sách.', '',
      'Gửi menu để quay lại menu chính. Khung đã lưu vẫn được giữ lại.',
    ].join('\n');
    return this.#set(userId, 'mgmt_frame_preview_file', { username, frameId, frameName }, t);
  }

  async #saveMusic(userId, username, fields, label) {
    const g = await this.#guard(userId, username, { write: true });
    if (g.error) return this.#music(userId, username, g.error);
    await this.backend.getMusic({ zaloUserId: userId, username }); // fresh read
    try {
      await this.backend.saveMusic({ zaloUserId: userId, username, fields });
    } catch (e) { return this.#music(userId, username, this.#errorText(e, username)); }
    const after = await this.backend.getMusic({ zaloUserId: userId, username });
    this.#log('music.save', username);
    const confirmed = Object.entries(fields).every(([k, v]) => after[k] === v);
    return this.#music(userId, username, confirmed
      ? `Đã cập nhật ${label} của tên Locket ${username}.`
      : `Thay đổi đang được kiểm tra. Chưa thể xác nhận ${label} của tên Locket ${username}. Bạn có thể tải lại thông tin; chưa cần gửi lại thao tác.`);
  }
}
