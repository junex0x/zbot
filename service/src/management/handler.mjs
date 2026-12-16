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
// no secrets in logs or replies (DNS link only to the verified owner in
// private chat; AI keys are never asked for in chat).

import {
  validateNoteText, parseDateVN, formatDateVN, formatTimeVN,
  validatePreferenceField, validateFrameImage, validatePreviewImage,
  validateAttachmentUrl, NOTE_MAX_COUNT, NOTE_MAX_CHARS,
  FRAME_MAX_DOWNLOAD_BYTES, WIDGET_MODES, WIDGET_THEMES, COUNT_PRESETS,
  REACTION_PRESETS, STREAK_STYLES, MUSIC_AUDIO_MODES, MUSIC_PRESETS, BONUS_APPS,
} from './validate.mjs';
import { ANDROID_GUIDE_MISSING } from './guide.mjs';

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim().replace(/\s+/g, ' ');

export const MANAGEMENT_GROUPS = [
  { id: 'account', label: 'Thông tin tài khoản' },
  { id: 'notes', label: 'Ghi chú' },
  { id: 'frames', label: 'Khung Photobooth' },
  { id: 'widget', label: 'Widget' },
  { id: 'reaction', label: 'Reaction' },
  { id: 'streak', label: 'Streak' },
  { id: 'goldDate', label: 'Ngày tham gia Gold' },
  { id: 'ai', label: 'AI' },
  { id: 'dns', label: 'DNS' },
  { id: 'music', label: 'Đĩa nhạc' },
  { id: 'bonus', label: 'Ứng dụng tặng kèm' },
  { id: 'guide', label: 'Hướng dẫn cài Gold' },
  { id: 'unsupported', label: 'Tính năng chưa hỗ trợ trong bot' },
];

const UNSUPPORTED_TEXT = [
  'Các tính năng sau chưa hỗ trợ trong bot (mình không giả lập là đã làm được):',
  '- Gắn khóa AI: cần nhập trên website đã đăng nhập, không gửi khóa qua chat.',
  '- Tải ảnh đĩa nhạc / file âm thanh đĩa nhạc: chưa xác minh với nhà cung cấp, dùng website.',
  '- Hiệu ứng/màu ghi chú và xóa tất cả ghi chú/khung cùng lúc: dùng website để tránh xóa nhầm.',
  '- Số ngày streak: hệ thống chỉ đổi kiểu hiển thị Streak, không đọc/ghi được con số.',
  '- Lượt dùng AI riêng cho từng username: không có số liệu riêng, chỉ có hạn mức chung theo khóa.',
  '- Hướng dẫn cài Gold cho Android: chưa có nội dung đã duyệt trong hệ thống.',
  '- Thu hồi/xóa hẳn DNS: nhà cung cấp không có chức năng này; chỉ đổi link mới được.',
].join('\n');

export class ManagementHandler {
  constructor({ backend, config = {}, linksFor, logger = null, now = () => Date.now(), downloader = null,
    onLinkMore = null, onUnlink = null }) {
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
    } catch { return { error: 'Hệ thống đang bận nên mình chưa kiểm tra được quyền. Bạn thử lại sau ít phút nhé.' }; }
    if (!perm.allowed) {
      return { error: `Bạn chưa có quyền quản lý username ${username} trong bot. Hãy liên kết/xác minh quyền sở hữu trước nhé.` };
    }
    if (write && perm.expired) {
      return { error: `Gói của username ${username} đã hết hạn nên mình chưa thay đổi được. Bạn vẫn xem được thông tin hiện tại; gia hạn xong mình chỉnh tiếp nhé.` };
    }
    return { expired: Boolean(perm.expired) };
  }

  /** Map backend errors to honest Vietnamese; never leak raw provider codes. */
  #errorText(e, username) {
    switch (e?.code) {
      case 'FORBIDDEN': return `Bạn không còn quyền quản lý username ${username} nên mình chưa thực hiện thay đổi.`;
      case 'EXPIRED': return `Gói của username ${username} đã hết hạn nên mình chưa thực hiện thay đổi. Bạn vẫn xem được thông tin hiện tại.`;
      case 'QUOTA_FULL': case 'BODY_TOO_LARGE': case 'INVALID_IMAGE':
      case 'INVALID_INPUT': case 'NOT_FOUND':
        return e.message; // backend messages are already customer-safe Vietnamese
      case 'TIMEOUT': case 'AMBIGUOUS':
        return 'Cần kiểm tra: hệ thống chưa xác nhận kết quả nên mình chưa dám báo là đã lưu, và mình sẽ không tự gửi lại để tránh trùng. Bạn mở lại mục này sau ít phút để xem trạng thái mới nhất nhé.';
      default:
        return 'Hệ thống đang gặp trục trặc nên mình chưa thực hiện được. Bạn thử lại sau ít phút nhé.';
    }
  }

  // ---------- entry ----------
  async start(userId) {
    const links = (await this.linksFor(userId)) ?? [];
    const usernames = links.map((l) => (typeof l === 'string' ? l : l.username)).filter(Boolean);
    if (!usernames.length) {
      this.#clear(userId);
      return ['Bạn chưa liên kết username nào với Zalo này. Hãy liên kết username bằng mã truy cập trước (mục Quản lý Locket của tôi), rồi quay lại nhé.'];
    }
    if (usernames.length === 1) return this.#choice(userId, usernames[0]);
    const lines = ['Bạn chọn username muốn quản lý:'];
    usernames.forEach((u, i) => lines.push(`${i + 1}. ${u}`));
    lines.push('0. Về menu');
    return this.#set(userId, 'mgmt_choose_username', { usernames }, lines.join('\n'));
  }

  #choice(userId, username) {
    const t = [
      `Username đang quản lý: ${username}`,
      'Bạn muốn cá nhân hóa bằng cách nào?',
      '1. Cá nhân hóa trên website',
      '2. Cá nhân hóa ngay trong bot',
      '3. Xem hướng dẫn cài Gold',
      ...(this.onLinkMore ? ['4. Liên kết thêm username'] : []),
      ...(this.onUnlink ? ['5. Hủy liên kết Zalo này'] : []),
      '0. Về menu',
    ].join('\n');
    return this.#set(userId, 'mgmt_choice', { username }, t);
  }

  #menu(userId, username, prefix) {
    const groups = MANAGEMENT_GROUPS.filter((g) => this.#groupEnabled(g.id));
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Quản lý Locket — username: ${username}`, 'Bạn chọn mục muốn xem/chỉnh:');
    groups.forEach((g, i) => lines.push(`${i + 1}. ${g.label}`));
    lines.push('0. Quay lại');
    return this.#set(userId, 'mgmt_menu', { username, groups: groups.map((g) => g.id) }, lines.join('\n'));
  }

  async handle(event) {
    const { zaloUserId: userId, text } = event ?? {};
    if (!userId || event.isOwn) return null;
    if (event.isGroup) return this.sessions.has(userId) ? [] : null; // private only
    const s = this.sessions.get(userId);
    if (!s) return null;
    if (this.now() > s.expiresAt) {
      this.#clear(userId);
      return ['Phiên thao tác quản lý đã hết hạn nên mình chưa thực hiện yêu cầu vừa rồi. Bạn mở lại mục Quản lý Locket của tôi nhé.'];
    }
    const n = norm(text);
    if (n === 'menu') { this.#clear(userId); return null; } // core shows main menu
    if (n === 'huy') {
      const { username } = s.data;
      return username ? this.#menu(userId, username, 'Đã hủy thao tác hiện tại.') : (this.#clear(userId), ['Đã hủy thao tác hiện tại.']);
    }
    try {
      return await this.#dispatch(userId, s, n, String(text ?? ''), event);
    } catch (e) {
      const username = s.data.username ?? '';
      return this.#menu(userId, username, this.#errorText(e, username));
    }
  }

  async #dispatch(userId, s, n, text, event) {
    const { username } = s.data;
    switch (s.step) {
      case 'mgmt_choose_username': {
        if (n === '0') { this.#clear(userId); return null; }
        const u = s.data.usernames[Number(n) - 1];
        return u ? this.#choice(userId, u) : this.#invalid(s);
      }
      case 'mgmt_choice': {
        if (n === '0') { this.#clear(userId); return null; }
        if (n === '1') {
          this.#clear(userId);
          return [[
            `Bạn mở website cá nhân hóa tại: ${this.#siteUrl()}`,
            `Đăng nhập bằng username ${username} và mã truy cập của bạn.`,
            'Vì an toàn, link không chứa mã truy cập và bot không tự đăng nhập thay bạn.',
            'Dữ liệu trên website và trong bot dùng chung một hệ thống nên thay đổi ở đâu cũng hiện ở nơi còn lại.',
          ].join('\n')];
        }
        if (n === '2') {
          const g = await this.#guard(userId, username);
          return g.error ? (this.#clear(userId), [g.error]) : this.#menu(userId, username);
        }
        if (n === '3') return this.#guideDevice(userId, username);
        if (n === '4' && this.onLinkMore) { this.#clear(userId); return this.onLinkMore(userId); }
        if (n === '5' && this.onUnlink) { this.#clear(userId); return this.onUnlink(userId, username); }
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
        if (n === '0') return this.#menu(userId, username);
        if (n === '1') return this.#showTroubleshooting(userId, username);
        return this.#invalid(s);
      }
      default:
        return this.#dispatchFeature(userId, s, n, text, event);
    }
  }

  #invalid(s) {
    return ['Mình chưa hiểu lựa chọn này. Bạn nhấn số trong danh sách, hoặc gõ "hủy" / "menu" nhé.', s.lastPrompt];
  }

  #guideDevice(userId, username) {
    const t = [`Hướng dẫn cài Gold — username: ${username}`, 'Bạn dùng thiết bị nào?', '1. iPhone/iPad', '2. Android', '0. Quay lại'].join('\n');
    return this.#set(userId, 'mgmt_guide_device', { username }, t);
  }
  #showGuide(userId, username, device) {
    const guide = this.#guide();
    if (device === 'android' && !guide.android) {
      return this.#menu(userId, username, ANDROID_GUIDE_MISSING);
    }
    const g = guide[device];
    if (!g?.steps?.length) {
      return this.#menu(userId, username, 'Hướng dẫn cài Gold chưa được cấu hình nội dung nên mình chưa thể gửi các bước cài đặt. Bạn liên hệ hỗ trợ giúp mình nhé.');
    }
    const lines = [g.title, `Username đang quản lý: ${username}`, ...g.steps];
    if (guide.troubleshooting?.steps?.length) lines.push('', '1. Xem xử lý sự cố');
    lines.push('0. Quay lại');
    return this.#set(userId, 'mgmt_guide', { username }, lines.join('\n'));
  }
  #showTroubleshooting(userId, username) {
    const t = this.#guide().troubleshooting;
    if (!t?.steps?.length) return this.#menu(userId, username, 'Chưa có nội dung xử lý sự cố đã duyệt. Bạn liên hệ hỗ trợ giúp mình nhé.');
    return this.#set(userId, 'mgmt_guide', { username }, [t.title, ...t.steps, '0. Quay lại'].join('\n'));
  }

  async #openGroup(userId, username, group) {
    if (!this.#groupEnabled(group)) {
      return this.#menu(userId, username, 'Mục này đang được admin tạm tắt trong bot. Bạn dùng website giúp mình nhé.');
    }
    if (group === 'guide') return this.#guideDevice(userId, username);
    if (group === 'unsupported') return this.#menu(userId, username, UNSUPPORTED_TEXT);
    const g = await this.#guard(userId, username);
    if (g.error) { this.#clear(userId); return [g.error]; }
    const expiredNote = g.expired ? '\nLưu ý: gói đã hết hạn, bạn xem được thông tin nhưng chưa thay đổi được.' : '';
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
    const rights = MANAGEMENT_GROUPS.filter((g) => this.#groupEnabled(g.id) && g.id !== 'unsupported')
      .map((g) => g.label).join(', ');
    const lines = [
      `Thông tin tài khoản — username: ${a.username}`,
      `Gói: ${a.plan ?? 'Chưa có số liệu'}`,
      `Trạng thái Gold: ${a.active ? 'Đang hoạt động' : 'Chưa hoạt động/đã hết hạn'}${a.status ? ` (${a.status})` : ''}`,
    ];
    if (a.activatedAt) lines.push(`Kích hoạt lúc: ${formatTimeVN(a.activatedAt)}`);
    lines.push(`Hạn Gold đến: ${a.expiresAt ? formatTimeVN(a.expiresAt) : 'Chưa có số liệu'}`);
    if (a.accessExpiresAt) lines.push(`Hạn truy cập web/bot đến: ${formatTimeVN(a.accessExpiresAt)}`);
    lines.push(`Ghi chú riêng: ${a.notesCount ?? 'Chưa có số liệu'}/${NOTE_MAX_COUNT}`,
      `Khung Photobooth: ${a.framesCount ?? 'Chưa có số liệu'}`,
      `Quyền quản lý trong bot: ${rights}`);
    if (a.eligibleBuy !== null && a.eligibleBuy !== undefined) {
      lines.push(`Có thể mua/gia hạn: ${a.eligibleBuy ? 'Có' : 'Không/Chưa rõ'}`);
    }
    return this.#menu(userId, username, lines.join('\n') + expiredNote);
  }

  // ---------- notes ----------
  async #notesList(userId, username, prefix = '') {
    const { notes, pinned, max } = await this.backend.listNotes({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Ghi chú — username: ${username} (${notes.length}/${max ?? NOTE_MAX_COUNT}, mỗi ghi chú tối đa ${NOTE_MAX_CHARS} ký tự)`);
    lines.push(pinned?.text ? `Ghi chú ghim: "${pinned.text}"` : 'Chưa có ghi chú ghim.');
    if (!notes.length) lines.push('Chưa có ghi chú riêng nào.');
    notes.forEach((note, i) => lines.push(`${i + 1}. "${note.text}"`));
    const base = notes.length;
    lines.push(`${base + 1}. Thêm ghi chú mới`,
      `${base + 2}. ${pinned?.text ? 'Sửa ghi chú ghim' : 'Thêm ghi chú ghim'}`);
    if (pinned?.text) lines.push(`${base + 3}. Bỏ ghim`);
    lines.push('0. Quay lại', 'Nhấn số của ghi chú để sửa/ghim/xóa nhé.');
    return this.#set(userId, 'mgmt_notes', { username, notes, pinned: pinned ?? null }, lines.join('\n'));
  }
  async #noteSelected(userId, username, note) {
    const t = [`Ghi chú của username ${username}: "${note.text}"`,
      '1. Sửa nội dung', '2. Ghim nội dung này', '3. Xóa ghi chú này', '0. Quay lại'].join('\n');
    return this.#set(userId, 'mgmt_note_item', { username, noteId: note.id, noteText: note.text }, t);
  }

  // ---------- frames ----------
  async #framesList(userId, username, prefix = '') {
    const { frames } = await this.backend.listFrames({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Khung Photobooth — username: ${username} (${frames.length} khung)`);
    lines.push('Lưu ý: hạn mức khung chưa được xác nhận thống nhất (tài liệu ghi 16 hoặc 40); hệ thống báo đầy thì mình báo đúng như vậy.');
    if (!frames.length) lines.push('Chưa có khung nào.');
    frames.forEach((f, i) => lines.push(
      `${i + 1}. ${f.name} — ${f.shots} ô ảnh — ảnh xem trước: ${f.hasPreview ? 'đã có' : 'chưa có'}`));
    lines.push(`${frames.length + 1}. Thêm khung mới`, '0. Quay lại',
      'Nhấn số của khung để đổi tên/thêm ảnh xem trước/xóa nhé.');
    return this.#set(userId, 'mgmt_frames', { username, frames }, lines.join('\n'));
  }

  async #downloadAttachment(userId, username, event) {
    const att = event.attachment;
    if (!att?.url) return { error: 'Mình chưa nhận được file. Bạn gửi file trực tiếp trong cuộc trò chuyện này nhé (gửi dạng file để giữ nguyên PNG gốc), hoặc gõ "hủy".' };
    const check = validateAttachmentUrl(att.url, { allowedHosts: this.config.attachmentHosts ?? [] });
    if (!check.ok) return { error: check.error };
    if (att.size && att.size > FRAME_MAX_DOWNLOAD_BYTES) {
      return { error: `File nặng ${(att.size / 1024 / 1024).toFixed(1)} MB, vượt giới hạn 8 MB. Bạn giảm dung lượng rồi gửi lại nhé.` };
    }
    if (!this.downloader) return { error: 'Bot chưa được nối chức năng nhận file nên mình chưa tải được ảnh. Bạn dùng website để tải khung giúp mình nhé.' };
    let bytes;
    try {
      bytes = await this.downloader({ url: check.url, maxBytes: FRAME_MAX_DOWNLOAD_BYTES });
    } catch { return { error: 'Mình tải file chưa thành công. Bạn gửi lại file giúp mình nhé.' }; }
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    if (buf.length > FRAME_MAX_DOWNLOAD_BYTES) return { error: 'File vượt giới hạn 8 MB nên mình không xử lý. Bạn giảm dung lượng rồi gửi lại nhé.' };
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
    lines.push(`Widget — username: ${username}`, 'Cấu hình hiện tại:');
    fields.forEach(([, label, v], i) => lines.push(`${i + 1}. ${this.#prefLine(label, v)}`));
    lines.push(`${fields.length + 1}. Đặt lại toàn bộ Widget/Reaction/Streak`, '0. Quay lại',
      'Nhấn số của mục muốn chỉnh nhé. Mỗi lần mình chỉ gửi đúng mục bạn chọn, không ghi đè mục khác.');
    return this.#set(userId, 'mgmt_widget', { username, fields: fields.map(([f, l]) => ({ field: f, label: l })) }, lines.join('\n'));
  }

  async #reaction(userId, username, prefix = '') {
    const p = await this.#prefs(userId, username);
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Reaction — username: ${username}`,
      `Preset hiện tại: ${p.reaction_preset ?? 'Chưa đặt'}`,
      'Bạn chọn preset mới:');
    REACTION_PRESETS.forEach((r, i) => lines.push(`${i + 1}. ${r}`));
    lines.push('0. Quay lại',
      'Reaction tùy chỉnh bằng 4–6 emoji hiện chỉ đặt trên website để tránh sai định dạng qua chat.');
    return this.#set(userId, 'mgmt_reaction', { username }, lines.join('\n'));
  }

  async #streak(userId, username, prefix = '') {
    const p = await this.#prefs(userId, username);
    const labels = { hourglass_spinning: 'Đồng hồ cát quay', hourglass: 'Đồng hồ cát', flame: 'Ngọn lửa' };
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Streak — username: ${username}`,
      `Kiểu hiển thị hiện tại: ${labels[p.streak_style] ?? p.streak_style ?? 'Chưa đặt'}`,
      'Lưu ý: đây chỉ là kiểu hiển thị, hệ thống không đọc/ghi được số ngày streak.',
      'Bạn chọn kiểu mới:');
    STREAK_STYLES.forEach((s, i) => lines.push(`${i + 1}. ${labels[s]} (${s})`));
    lines.push('0. Quay lại');
    return this.#set(userId, 'mgmt_streak', { username }, lines.join('\n'));
  }

  async #savePreference(userId, username, field, value, label) {
    const v = validatePreferenceField(field, value);
    if (!v.ok) return this.#menu(userId, username, v.error);
    const g = await this.#guard(userId, username, { write: true });
    if (g.error) return this.#menu(userId, username, g.error);
    await this.#prefs(userId, username); // fresh read before edit
    try {
      await this.backend.savePreferences({ zaloUserId: userId, username, fields: v.fields });
    } catch (e) { return this.#menu(userId, username, this.#errorText(e, username)); }
    const after = await this.#prefs(userId, username); // read-back confirm
    this.#log('preferences.save', username);
    const shown = field.endsWith('date') || field === 'birthday'
      ? formatDateVN(after[field]) : (after[field] ?? 'Chưa đặt');
    return this.#menu(userId, username,
      `Đã lưu ${label} cho username ${username}. Giá trị hệ thống xác nhận: ${shown}.`);
  }

  // ---------- gold date / ai / dns / music / bonus ----------
  async #goldDate(userId, username, prefix = '') {
    const { date } = await this.backend.getGoldDate({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Ngày tham gia Gold — username: ${username}`,
      `Ngày đang hiển thị: ${date ? formatDateVN(date) : 'Chưa đặt'}`,
      'Đây là ngày hiển thị trên hồ sơ, không phải hạn gói Gold.',
      '1. Đổi ngày tham gia Gold', '2. Xóa ngày đang đặt', '0. Quay lại');
    return this.#set(userId, 'mgmt_gold_date', { username, date: date ?? null }, lines.join('\n'));
  }

  async #ai(userId, username, prefix = '') {
    const ai = await this.backend.getAiStatus({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`AI — username: ${username}`,
      `Trạng thái khóa AI: ${ai.configured ? 'Đã gắn khóa' : 'Chưa gắn khóa'}`,
      ai.shared
        ? 'Khóa này dùng chung: lượt dùng tính chung theo khóa cho nhiều người, hệ thống không có số liệu riêng cho từng username nên mình không báo số lượt cá nhân.'
        : 'Hệ thống không có số liệu lượt dùng riêng cho từng username nên mình không báo số lượt cá nhân.',
      '1. Cách gắn/đổi khóa AI trên website');
    if (ai.configured) lines.push('2. Xóa khóa AI đang gắn');
    lines.push('0. Quay lại',
      'Tuyệt đối không gửi khóa AI (Account ID/Token) qua chat này nhé.');
    return this.#set(userId, 'mgmt_ai', { username, configured: ai.configured }, lines.join('\n'));
  }

  async #dns(userId, username, prefix = '') {
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`DNS — username: ${username}`,
      'Link DNS là thông tin riêng của bạn, chỉ xem trong cuộc trò chuyện riêng này và không chia sẻ cho người khác.',
      '1. Xem link DNS hiện tại', '2. Đổi link DNS mới', '3. Xem hướng dẫn cài Gold', '0. Quay lại');
    return this.#set(userId, 'mgmt_dns', { username }, lines.join('\n'));
  }

  async #music(userId, username, prefix = '') {
    const m = await this.backend.getMusic({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Đĩa nhạc — username: ${username}`,
      'Lưu ý: đĩa nhạc chưa nằm trong hợp đồng API đã xác minh; mình chỉ chỉnh phần cài đặt có trong hệ thống và đọc lại để xác nhận, nếu hệ thống từ chối mình sẽ báo đúng lỗi.',
      `Hiệu ứng đĩa nhạc: ${m.fx_enabled ? 'Bật' : 'Tắt'}`,
      `Chế độ âm thanh: ${m.audio_mode ?? 'Chưa có số liệu'}`,
      `Bản nhạc có sẵn: ${m.preset ?? 'Chưa chọn'}`,
      '1. Bật/tắt hiệu ứng', '2. Đổi chế độ âm thanh', '3. Chọn bản nhạc có sẵn',
      '4. Tải ảnh đĩa nhạc/file âm thanh', '0. Quay lại');
    return this.#set(userId, 'mgmt_music', { username, music: m }, lines.join('\n'));
  }

  async #bonus(userId, username, prefix = '') {
    const { apps } = await this.backend.getBonusApps({ zaloUserId: userId, username });
    const lines = [];
    if (prefix) lines.push(prefix, '');
    lines.push(`Ứng dụng tặng kèm — username: ${username}`,
      'Lưu ý: mục này chưa nằm trong hợp đồng API đã xác minh; mình đọc lại sau khi đổi để xác nhận, nếu hệ thống từ chối mình sẽ báo đúng lỗi.');
    BONUS_APPS.forEach((app, i) => {
      const v = apps?.[app.id];
      lines.push(`${i + 1}. ${app.label}: ${v === true ? 'Bật' : v === false ? 'Tắt' : 'Chưa có số liệu'}`);
    });
    lines.push('0. Quay lại', 'Nhấn số của ứng dụng để bật/tắt nhé.');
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
        if (idx === notes.length + 1) {
          if (notes.length >= NOTE_MAX_COUNT) {
            return this.#notesList(userId, username,
              `Đã đủ ${NOTE_MAX_COUNT} ghi chú riêng nên chưa thêm được. Bạn xóa bớt một ghi chú rồi thêm lại nhé.`);
          }
          return this.#set(userId, 'mgmt_note_add', { username },
            `Bạn gửi nội dung ghi chú mới cho username ${username} (tối đa ${NOTE_MAX_CHARS} ký tự) nhé. Gõ "hủy" để bỏ qua.`);
        }
        if (idx === notes.length + 2) {
          return this.#set(userId, 'mgmt_pinned_set', { username },
            `Bạn gửi nội dung ghi chú ghim cho username ${username} (tối đa ${NOTE_MAX_CHARS} ký tự) nhé. Gõ "hủy" để bỏ qua.`);
        }
        if (pinned?.text && idx === notes.length + 3) {
          const t = [`Bạn chắc chắn bỏ ghim ghi chú "${pinned.text}" của username ${username}?`,
            '1. Xác nhận bỏ ghim', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_pinned_delete_confirm', { username }, t);
        }
        return this.#invalid(s);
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
              return this.#notesList(userId, username, `Đã đủ ${NOTE_MAX_COUNT} ghi chú riêng nên chưa thêm được. Bạn xóa bớt một ghi chú rồi thêm lại nhé.`);
            }
            await this.backend.createNote({ zaloUserId: userId, username, text: v.text });
            this.#log('notes.create', username);
            return this.#notesList(userId, username, `Đã thêm ghi chú "${v.text}" cho username ${username}.`);
          }
          if (s.step === 'mgmt_pinned_set') {
            await this.backend.setPinned({ zaloUserId: userId, username, text: v.text });
            this.#log('pinned.save', username);
            return this.#notesList(userId, username, `Đã ghim ghi chú "${v.text}" cho username ${username}.`);
          }
          await this.backend.updateNote({ zaloUserId: userId, username, id: s.data.noteId, text: v.text });
          this.#log('notes.update', username);
          return this.#notesList(userId, username, `Đã sửa ghi chú thành "${v.text}" cho username ${username}.`);
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_note_item': {
        if (n === '0') return this.#notesList(userId, username);
        if (n === '1') {
          return this.#set(userId, 'mgmt_note_edit', { username, noteId: s.data.noteId },
            `Bạn gửi nội dung mới cho ghi chú của username ${username} (tối đa ${NOTE_MAX_CHARS} ký tự) nhé. Gõ "hủy" để bỏ qua.`);
        }
        if (n === '2') {
          const g = await this.#guard(userId, username, { write: true });
          if (g.error) return this.#notesList(userId, username, g.error);
          try {
            await this.backend.setPinned({ zaloUserId: userId, username, text: s.data.noteText });
            this.#log('pinned.save', username);
            return this.#notesList(userId, username, `Đã ghim ghi chú "${s.data.noteText}" cho username ${username}.`);
          } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
        }
        if (n === '3') {
          const t = [`Bạn chắc chắn xóa ghi chú "${s.data.noteText}" của username ${username}? Xóa rồi không khôi phục được.`,
            '1. Xác nhận xóa', '0. Quay lại'].join('\n');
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
            return this.#notesList(userId, username, `Đã xóa ghi chú "${s.data.noteText}" của username ${username}.`);
          }
          await this.backend.deletePinned({ zaloUserId: userId, username });
          this.#log('pinned.delete', username);
          return this.#notesList(userId, username, `Đã bỏ ghim ghi chú của username ${username}.`);
        } catch (e) { return this.#notesList(userId, username, this.#errorText(e, username)); }
      }
      // ----- frames -----
      case 'mgmt_frames': {
        if (n === '0') return back();
        const { frames } = s.data;
        const idx = Number(n);
        if (idx >= 1 && idx <= frames.length) {
          const f = frames[idx - 1];
          const t = [`Khung "${f.name}" (${f.shots} ô ảnh) của username ${username}:`,
            '1. Đổi tên khung', '2. Gửi ảnh xem trước (icon)', '3. Xóa khung này', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_frame_item', { username, frameId: f.id, frameName: f.name }, t);
        }
        if (idx === frames.length + 1) {
          return this.#set(userId, 'mgmt_frame_name', { username },
            `Bạn gửi tên khung mới cho username ${username} nhé. Gõ "hủy" để bỏ qua.`);
        }
        return this.#invalid(s);
      }
      case 'mgmt_frame_name': {
        const name = text.trim();
        if (!name || name.length > 120) return ['Tên khung cần từ 1 đến 120 ký tự. Bạn gửi lại nhé.', s.lastPrompt];
        const t = [`Khung "${name}" cho username ${username} có mấy ô ảnh?`,
          '1. 1 ô', '2. 2 ô', '3. 3 ô', '4. 4 ô', '0. Quay lại'].join('\n');
        return this.#set(userId, 'mgmt_frame_shots', { username, name }, t);
      }
      case 'mgmt_frame_shots': {
        if (n === '0') return this.#framesList(userId, username);
        const shots = Number(n);
        if (![1, 2, 3, 4].includes(shots)) return this.#invalid(s);
        const t = [
          `Bạn gửi file PNG của khung "${s.data.name}" (${shots} ô) cho username ${username} nhé.`,
          'Yêu cầu: PNG đúng 1080×1080, nền trong suốt (RGBA), file thật nhẹ (khoảng dưới 6 KB; dữ liệu gửi đi giới hạn khoảng 8,5 KB).',
          'Hãy gửi dạng file để giữ nguyên PNG gốc; gửi dạng ảnh qua Zalo thường bị đổi thành JPG và mất trong suốt.',
          'Gõ "hủy" để bỏ qua.',
        ].join('\n');
        return this.#set(userId, 'mgmt_frame_file', { username, name: s.data.name, shots }, t);
      }
      case 'mgmt_frame_file': {
        const dl = await this.#downloadAttachment(userId, username, event);
        if (dl.error) return [dl.error, s.lastPrompt];
        const v = validateFrameImage(dl.bytes, { name: s.data.name, shots: s.data.shots });
        if (!v.ok) return [v.error, 'Bạn gửi lại file đúng yêu cầu, hoặc gõ "hủy" nhé.'];
        const t = [
          `Kiểm tra trước khi lưu khung cho username ${username}:`,
          `Tên khung: ${s.data.name}`, `Số ô ảnh: ${s.data.shots}`,
          `Ảnh: PNG ${v.info.width}×${v.info.height}, có nền trong suốt, file ${(v.fileBytes / 1024).toFixed(1)} KB (dữ liệu gửi đi khoảng ${(v.bodyBytes / 1024).toFixed(1)} KB).`,
          'Mình giữ nguyên file của bạn, không tự sửa/thu nhỏ.',
          '1. Xác nhận lưu khung', '0. Hủy',
        ].join('\n');
        return this.#set(userId, 'mgmt_frame_confirm',
          { username, name: s.data.name, shots: s.data.shots, bytes: dl.bytes }, t);
      }
      case 'mgmt_frame_confirm': {
        if (n === '0') return this.#framesList(userId, username, 'Đã hủy, mình chưa lưu khung nào.');
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          const { frame } = await this.backend.uploadFrame({
            zaloUserId: userId, username, name: s.data.name, shots: s.data.shots,
            imageBase64: Buffer.from(s.data.bytes).toString('base64'),
          });
          this.#log('frames.upload', username);
          const t = [`Đã lưu khung "${frame.name}" (${frame.shots} ô) cho username ${username}.`,
            'Bạn có muốn gửi thêm ảnh xem trước (icon) cho khung này không?',
            '1. Gửi ảnh xem trước', '0. Xong'].join('\n');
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
        if (!v.ok) return [v.error, 'Bạn gửi lại ảnh đúng yêu cầu, hoặc gõ "hủy" nhé.'];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          const r = await this.backend.uploadFramePreview({
            zaloUserId: userId, username, id: s.data.frameId,
            previewImageBase64: Buffer.from(dl.bytes).toString('base64'),
          });
          this.#log('frames.preview', username);
          return this.#framesList(userId, username, r.previewWarning
            ? `Khung "${s.data.frameName}" đã giữ nguyên nhưng ảnh xem trước chưa lưu được. Bạn thử lại sau nhé.`
            : `Đã lưu ảnh xem trước cho khung "${s.data.frameName}" của username ${username}.`);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_frame_item': {
        if (n === '0') return this.#framesList(userId, username);
        if (n === '1') {
          return this.#set(userId, 'mgmt_frame_rename', { username, frameId: s.data.frameId, frameName: s.data.frameName },
            `Bạn gửi tên mới cho khung "${s.data.frameName}" của username ${username} nhé. Gõ "hủy" để bỏ qua.`);
        }
        if (n === '2') return this.#awaitPreview(userId, username, s.data.frameId, s.data.frameName);
        if (n === '3') {
          const t = [`Bạn chắc chắn xóa khung "${s.data.frameName}" của username ${username}? Xóa rồi không khôi phục được.`,
            '1. Xác nhận xóa', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_frame_delete_confirm', { username, frameId: s.data.frameId, frameName: s.data.frameName }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_frame_rename': {
        const name = text.trim();
        if (!name || name.length > 120) return ['Tên khung cần từ 1 đến 120 ký tự. Bạn gửi lại nhé.', s.lastPrompt];
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#framesList(userId, username, g.error);
        try {
          await this.backend.updateFrame({ zaloUserId: userId, username, id: s.data.frameId, name });
          this.#log('frames.update', username);
          return this.#framesList(userId, username, `Đã đổi tên khung thành "${name}" cho username ${username}.`);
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
          return this.#framesList(userId, username, `Đã xóa khung "${s.data.frameName}" của username ${username}.`);
        } catch (e) { return this.#framesList(userId, username, this.#errorText(e, username)); }
      }
      // ----- widget / reaction / streak -----
      case 'mgmt_widget': {
        if (n === '0') return back();
        const idx = Number(n);
        if (idx === s.data.fields.length + 1) {
          const t = [`Bạn chắc chắn đặt lại toàn bộ Widget, Reaction và Streak của username ${username} về mặc định?`,
            'Thao tác này xóa cả ba nhóm cài đặt cùng lúc và không khôi phục được.',
            '1. Xác nhận đặt lại tất cả', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_prefs_reset_confirm', { username }, t);
        }
        const f = s.data.fields[idx - 1];
        if (!f) return this.#invalid(s);
        const enums = { widget_mode: WIDGET_MODES, widget_theme: WIDGET_THEMES, count_preset: COUNT_PRESETS };
        if (enums[f.field]) {
          const lines = [`${f.label} cho username ${username} — bạn chọn giá trị mới:`];
          enums[f.field].forEach((v, i) => lines.push(`${i + 1}. ${v}`));
          lines.push('0. Quay lại');
          return this.#set(userId, 'mgmt_pref_enum', { username, field: f.field, label: f.label, options: enums[f.field] }, lines.join('\n'));
        }
        if (f.field === 'tet_countdown') {
          const t = [`Đếm ngược Tết cho username ${username}:`, '1. Bật', '2. Tắt', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_pref_bool', { username, field: f.field, label: f.label }, t);
        }
        const isDate = ['birthday', 'love_date', 'custom_event_date'].includes(f.field);
        return this.#set(userId, 'mgmt_pref_input', { username, field: f.field, label: f.label },
          isDate
            ? `Bạn gửi ${f.label.toLowerCase()} cho username ${username} theo mẫu ngày/tháng/năm, ví dụ 14/02/2024 nhé. Gõ "hủy" để bỏ qua.`
            : `Bạn gửi ${f.label.toLowerCase()} cho username ${username} (tối đa 200 ký tự) nhé. Gõ "hủy" để bỏ qua.`);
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
          return this.#menu(userId, username, 'Đặt lại toàn bộ chưa được nối trong bot. Bạn dùng website giúp mình nhé.');
        }
        try {
          await this.backend.resetPreferences({ zaloUserId: userId, username });
          this.#log('preferences.reset', username);
          return this.#menu(userId, username, `Đã đặt lại Widget/Reaction/Streak của username ${username} về mặc định.`);
        } catch (e) { return this.#menu(userId, username, this.#errorText(e, username)); }
      }
      case 'mgmt_reaction': {
        if (n === '0') return back();
        const value = REACTION_PRESETS[Number(n) - 1];
        if (!value) return this.#invalid(s);
        return this.#savePreference(userId, username, 'reaction_preset', value, 'Reaction');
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
            `Bạn gửi ngày tham gia Gold cho username ${username} theo mẫu ngày/tháng/năm, ví dụ 14/02/2024 (năm 1970–2100) nhé. Gõ "hủy" để bỏ qua.`);
        }
        if (n === '2') {
          const t = [`Bạn chắc chắn xóa ngày tham gia Gold đang đặt của username ${username}?`,
            '1. Xác nhận xóa', '0. Quay lại'].join('\n');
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
            `Đã lưu ngày tham gia Gold cho username ${username}. Hệ thống xác nhận: ${after.date ? formatDateVN(after.date) : 'Chưa đặt'}.`);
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
          return this.#goldDate(userId, username, `Đã xóa ngày tham gia Gold của username ${username}.`);
        } catch (e) { return this.#goldDate(userId, username, this.#errorText(e, username)); }
      }
      // ----- ai -----
      case 'mgmt_ai': {
        if (n === '0') return back();
        if (n === '1') {
          const lines = [
            `Gắn/đổi khóa AI cho username ${username} thực hiện trên website đã đăng nhập: ${this.#siteUrl()}`,
            'Đăng nhập bằng username và mã truy cập của bạn, vào mục AI để nhập khóa.',
            'Vì an toàn, bot không nhận khóa AI qua chat và link không chứa thông tin bí mật.',
          ];
          const aiGuide = this.#guide().ai;
          if (aiGuide?.steps?.length) lines.push('', aiGuide.title, ...aiGuide.steps);
          return this.#ai(userId, username, lines.join('\n'));
        }
        if (n === '2' && s.data.configured) {
          const t = [`Bạn chắc chắn xóa khóa AI đang gắn cho username ${username}? Tính năng AI có thể ngừng hoạt động tới khi gắn khóa mới.`,
            '1. Xác nhận xóa khóa AI', '0. Quay lại'].join('\n');
          return this.#set(userId, 'mgmt_ai_delete_confirm', { username }, t);
        }
        return this.#invalid(s);
      }
      case 'mgmt_ai_delete_confirm': {
        if (n === '0') return this.#ai(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#ai(userId, username, g.error);
        try {
          await this.backend.deleteAiKey({ zaloUserId: userId, username });
          this.#log('ai.delete', username);
          return this.#ai(userId, username, `Đã xóa khóa AI của username ${username}.`);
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
              ? `Link DNS của username ${username} (chỉ dành cho bạn, đừng chia sẻ):\n${dnsUrl}`
              : `Username ${username} chưa có link DNS trong hệ thống. Bạn liên hệ hỗ trợ giúp mình nhé.`);
          } catch (e) { return this.#dns(userId, username, this.#errorText(e, username)); }
        }
        if (n === '2') {
          const t = [
            `Bạn chắc chắn đổi link DNS mới cho username ${username}?`,
            'Lưu ý thật lòng: tài liệu ghi link cũ sẽ hết hiệu lực, nhưng chưa được xác minh hồ sơ đã cài trên máy có bị vô hiệu hay không. Sau khi đổi, bạn nên cài lại hồ sơ mới theo hướng dẫn.',
            '1. Xác nhận đổi link DNS', '0. Quay lại',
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
            `Đã đổi link DNS mới cho username ${username} (chỉ dành cho bạn, đừng chia sẻ):\n${dnsUrl}\nBạn cài lại hồ sơ theo mục Hướng dẫn cài Gold nhé.`);
        } catch (e) { return this.#dns(userId, username, this.#errorText(e, username)); }
      }
      // ----- music -----
      case 'mgmt_music': {
        if (n === '0') return back();
        if (n === '4') {
          return this.#music(userId, username,
            `Tải ảnh đĩa nhạc/file âm thanh cho username ${username} chưa hỗ trợ trong bot vì chưa xác minh với nhà cung cấp (định dạng/giới hạn file chưa chắc chắn). Bạn dùng website ${this.#siteUrl()} giúp mình nhé; mình không hứa tải qua chat sẽ hiển thị trong Locket.`);
        }
        if (n === '1') return this.#saveMusic(userId, username, { fx_enabled: !s.data.music.fx_enabled }, 'hiệu ứng đĩa nhạc');
        if (n === '2') {
          const lines = [`Chế độ âm thanh đĩa nhạc cho username ${username} — bạn chọn:`];
          MUSIC_AUDIO_MODES.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
          lines.push('0. Quay lại');
          return this.#set(userId, 'mgmt_music_mode', { username, music: s.data.music }, lines.join('\n'));
        }
        if (n === '3') {
          const lines = [`Bản nhạc có sẵn cho username ${username} — bạn chọn:`];
          MUSIC_PRESETS.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
          lines.push('0. Quay lại');
          return this.#set(userId, 'mgmt_music_preset', { username, music: s.data.music }, lines.join('\n'));
        }
        return this.#invalid(s);
      }
      case 'mgmt_music_mode': {
        if (n === '0') return this.#music(userId, username);
        const mode = MUSIC_AUDIO_MODES[Number(n) - 1];
        if (!mode) return this.#invalid(s);
        if (mode === 'preset' && !s.data.music.preset) {
          const lines = ['Chế độ "preset" cần chọn một bản nhạc có sẵn. Bạn chọn bản nhạc:'];
          MUSIC_PRESETS.forEach((m, i) => lines.push(`${i + 1}. ${m}`));
          lines.push('0. Quay lại');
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
      // ----- bonus -----
      case 'mgmt_bonus': {
        if (n === '0') return back();
        const app = BONUS_APPS[Number(n) - 1];
        if (!app) return this.#invalid(s);
        const current = s.data.apps?.[app.id];
        const target = current !== true;
        const t = [`Bạn chắc chắn ${target ? 'bật' : 'tắt'} ${app.label} tặng kèm cho username ${username}?`,
          '1. Xác nhận', '0. Quay lại'].join('\n');
        return this.#set(userId, 'mgmt_bonus_confirm', { username, app: app.id, label: app.label, enabled: target }, t);
      }
      case 'mgmt_bonus_confirm': {
        if (n === '0') return this.#bonus(userId, username);
        if (n !== '1') return this.#invalid(s);
        const g = await this.#guard(userId, username, { write: true });
        if (g.error) return this.#bonus(userId, username, g.error);
        try {
          await this.backend.setBonusApp({ zaloUserId: userId, username, app: s.data.app, enabled: s.data.enabled });
          const { apps } = await this.backend.getBonusApps({ zaloUserId: userId, username });
          this.#log('bonus.set', username);
          if (apps?.[s.data.app] !== s.data.enabled) {
            return this.#bonus(userId, username,
              `Cần kiểm tra: hệ thống chưa xác nhận trạng thái ${s.data.label} của username ${username}. Bạn mở lại mục này sau ít phút nhé.`);
          }
          return this.#bonus(userId, username,
            `Đã ${s.data.enabled ? 'bật' : 'tắt'} ${s.data.label} tặng kèm cho username ${username}.`);
        } catch (e) { return this.#bonus(userId, username, this.#errorText(e, username)); }
      }
      default:
        return this.#menu(userId, username);
    }
  }

  #awaitPreview(userId, username, frameId, frameName) {
    const t = [
      `Bạn gửi ảnh xem trước (icon) cho khung "${frameName}" của username ${username} nhé.`,
      'Ảnh PNG/JPG/WEBP thật nhẹ (khoảng dưới 6 KB; dữ liệu gửi đi giới hạn khoảng 8,5 KB). Gửi dạng file để giữ nguyên chất lượng.',
      'Gõ "hủy" để bỏ qua.',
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
      ? `Đã lưu ${label} cho username ${username} và hệ thống đã xác nhận khi đọc lại.`
      : `Cần kiểm tra: hệ thống chưa xác nhận ${label} của username ${username} khi đọc lại. Bạn mở lại mục Đĩa nhạc sau ít phút nhé.`);
  }
}
