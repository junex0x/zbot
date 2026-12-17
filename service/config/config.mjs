// Bot configuration: schema, safe defaults, validation.
// Config is admin-editable content (prices, texts, guide, toggles). It must
// never contain secrets or executable code; validateConfig enforces that.
// NOTE: bot prices are independent from web shop prices, and the customer
// contact link is independent from the owner-notification recipient.
import { DEFAULT_MANAGEMENT_GUIDE } from '../src/management/guide.mjs';

export const DEFAULT_CONFIG = Object.freeze({
  prices: { year: 30000, lifetime: 60000 }, // VND, bot-only price list
  packageNames: { year: '1 năm', lifetime: 'vĩnh viễn' },
  // Where paid-package customers are sent. Configurable; NOT the notification recipient.
  adminContactUrl: 'https://zalo.me/0783993549',
  // Manual-transfer fallback for paid orders, admin-configured. Empty =
  // not configured: bot falls back to contact-admin and never invents
  // bank details. The SePay checkout link (when configured server-side)
  // is primary; this is shown alongside as the manual option.
  payment: { bankName: '', accountNumber: '', accountHolder: '', note: '' },
  customerSiteUrl: 'https://hinalkg12.vercel.app',
  adminSiteUrl: '', // optional, only used inside owner notifications
  // Defaults preserve the bot's current menu wording; admin config_sync
  // overrides take effect in the menu (see ConversationEngine.menuText).
  greeting: 'Chào bạn! Mình giúp bạn dùng Locket Gold.',
  menuIntro: 'Bạn muốn làm gì? Chỉ cần gõ số rồi gửi. Ví dụ: gõ 1',
  menuLabels: {
    trial: 'Dùng thử miễn phí 24 giờ', paid: 'Mua Locket Gold (xem giá)',
    guide: 'Cài đặt Gold trên iPhone', support: 'Cần người hỗ trợ',
  },
  faqText: '',
  postActivationMessage: '',
  trialBenefits: [
    'Trải nghiệm Locket Gold trong 24 giờ, không cần chuyển khoản.',
  ],
  trialConditions: [
    'Áp dụng theo điều kiện của hệ thống cho từng username. Thời điểm hết hạn được thông báo sau khi kích hoạt thành công.',
  ],
  // Guide content comes ONLY from here (admin-configured). Empty = not configured;
  // the bot must say so instead of inventing steps/DNS/links.
  guide: { iphone: null, android: null }, // { title, steps: [string] }
  toggles: {
    autoReply: true,
    trialIntake: true, // nhận kích hoạt 24 giờ
    maintenanceMode: false,
    notifications: true,
  },
  maintenanceMessage: 'Locket Studio đang bảo trì chức năng này. Bạn có thể quay lại sau hoặc liên hệ admin nếu cần hỗ trợ.',
  // Per-group in-bot personalization/management switches (shared with the
  // management module; only an explicit false disables a group). Admin
  // config_sync may use the alias photobooth -> frames (mapped in poller).
  // Purchase-only bot (owner 2026-12-17): personalization is website-only.
  personalizationGroups: {
    account: true, notes: false, frames: false, widget: false, reaction: false,
    streak: false, goldDate: false, ai: true, dns: true, music: false,
    bonus: false, guide: true, unsupported: false,
  },
  personalizationGroupLabels: {
    account: 'Thông tin chi tiết', notes: 'Ghi chú', frames: 'Khung ảnh Photobooth',
    widget: 'Widget — thông tin và ngày kỷ niệm', reaction: 'Reaction — biểu cảm',
    streak: 'Streak — kiểu hiển thị',
    goldDate: 'Ngày tham gia Gold', ai: 'AI — trạng thái và cài đặt',
    dns: 'Hồ sơ cài Gold (DNS)', music: 'Đĩa nhạc',
    bonus: 'Ứng dụng đi kèm', guide: 'Hướng dẫn cài Gold',
    unsupported: 'Tính năng khác và hỗ trợ',
  },
  // Approved Gold guide for the management module (iPhone/troubleshooting/AI
  // verbatim; android stays null until approved content exists — never invent).
  managementGuide: structuredClone(DEFAULT_MANAGEMENT_GUIDE),
  // Hosts the attachment downloader may fetch from (Zalo file hosts).
  // Empty = any public https host (private-IP/SSRF guards still apply);
  // admin should pin the real Zalo file hosts once verified on device.
  attachmentHosts: [],
  // Owner notifications: verified Zalo user ID of the owner + per-event toggles.
  notificationRecipientId: '',
  notificationEvents: {
    webOrder: true, zaloOrder: true, pending: true, verifiedPayment: true,
    activationSuccess: true, activationFailure: true, supportRequest: true, disconnect: true,
  },
  sessionTtlMs: 15 * 60 * 1000, // conversation operation-session expiry
  sensitiveReverifyMs: 10 * 60 * 1000,
  maxAccessCodeAttempts: 5,
  accessCodeLockMs: 15 * 60 * 1000,
  allowMultipleUsernames: true,
});

const FORBIDDEN_CONTENT = [
  /<script/i, /javascript:/i, /\bfunction\s*\(/, /=>/, /\beval\s*\(/,
  /(api[_-]?key|service[_-]?role|bearer\s|password\s*[:=]|secret\s*[:=]|token\s*[:=])/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function checkText(value, path, errors) {
  if (typeof value !== 'string') { errors.push(`${path} phải là chuỗi`); return; }
  if (value.length > 4000) errors.push(`${path} quá dài`);
  for (const re of FORBIDDEN_CONTENT) {
    if (re.test(value)) { errors.push(`${path} chứa nội dung không được phép (mã/bí mật)`); return; }
  }
}

function checkHttpsUrl(value, path, errors, { allowEmpty = false } = {}) {
  if (allowEmpty && value === '') return;
  let url;
  try { url = new URL(value); } catch { errors.push(`${path} không phải URL hợp lệ`); return; }
  if (url.protocol !== 'https:') errors.push(`${path} phải là https`);
  if (url.username || url.password) errors.push(`${path} không được chứa thông tin đăng nhập`);
}

/**
 * Normalize an admin config_sync payload into bot overrides: map the
 * admin personalization group name photobooth -> frames. Pure; the caller
 * validates via loadConfig. A null admin guide means "not configured in
 * admin", never "delete the bot's approved guide" (handled by poller).
 */
export function normalizeAdminConfigOverrides(payloadConfig) {
  const overrides = structuredClone(payloadConfig ?? {});
  const groups = overrides.personalizationGroups;
  if (groups && typeof groups === 'object' && !Array.isArray(groups)) {
    if (groups.photobooth !== undefined && groups.frames === undefined) {
      groups.frames = groups.photobooth;
    }
    delete groups.photobooth;
  }
  const labels = overrides.personalizationGroupLabels;
  if (labels && typeof labels === 'object' && !Array.isArray(labels)) {
    if (labels.photobooth !== undefined && labels.frames === undefined) {
      labels.frames = labels.photobooth;
    }
    delete labels.photobooth;
  }
  return overrides;
}

/** Merge admin overrides over defaults, then validate. Throws on invalid config. */
export function loadConfig(overrides = {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  const merge = (target, src) => {
    for (const [k, v] of Object.entries(src ?? {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        merge(target[k], v);
      } else target[k] = v;
    }
  };
  merge(cfg, overrides);
  const errors = validateConfig(cfg);
  if (errors.length) throw new Error(`Cấu hình bot không hợp lệ: ${errors.join('; ')}`);
  return cfg;
}

export function validateConfig(cfg) {
  const errors = [];
  for (const key of ['year', 'lifetime']) {
    const p = cfg.prices?.[key];
    if (!Number.isInteger(p) || p <= 0 || p > 100_000_000) errors.push(`prices.${key} phải là số nguyên dương (VND)`);
  }
  checkHttpsUrl(cfg.adminContactUrl, 'adminContactUrl', errors);
  checkHttpsUrl(cfg.customerSiteUrl, 'customerSiteUrl', errors);
  checkHttpsUrl(cfg.adminSiteUrl, 'adminSiteUrl', errors, { allowEmpty: true });
  for (const f of ['greeting', 'menuIntro', 'faqText', 'maintenanceMessage']) checkText(cfg[f] ?? '', f, errors);
  // Payment info is public bank details shown to customers, not a secret;
  // still shape-checked so a pasted key can never be displayed.
  if (cfg.payment !== undefined) {
    if (typeof cfg.payment !== 'object' || cfg.payment === null || Array.isArray(cfg.payment)) {
      errors.push('payment phải là object');
    } else {
      for (const f of ['bankName', 'accountHolder', 'note']) {
        const v = cfg.payment[f] ?? '';
        if (typeof v !== 'string' || v.length > 120) errors.push(`payment.${f} chưa hợp lệ`);
        else if (v && FORBIDDEN_CONTENT.some((re) => re.test(v))) errors.push(`payment.${f} chứa nội dung không được phép`);
      }
      const acct = cfg.payment.accountNumber ?? '';
      if (typeof acct !== 'string' || (acct !== '' && !/^[0-9][0-9 .]{3,29}$/.test(acct))) {
        errors.push('payment.accountNumber phải là số tài khoản (chữ số) hoặc để trống');
      }
    }
  }
  for (const f of ['trialBenefits', 'trialConditions']) {
    if (!Array.isArray(cfg[f])) errors.push(`${f} phải là danh sách`);
    else cfg[f].forEach((t, i) => checkText(t, `${f}[${i}]`, errors));
  }
  for (const device of ['iphone', 'android']) {
    const g = cfg.guide?.[device];
    if (g === null || g === undefined) continue;
    if (typeof g !== 'object' || !Array.isArray(g.steps) || g.steps.length === 0) {
      errors.push(`guide.${device} phải có title và steps không rỗng`); continue;
    }
    checkText(g.title ?? '', `guide.${device}.title`, errors);
    g.steps.forEach((s, i) => checkText(s, `guide.${device}.steps[${i}]`, errors));
  }
  if (cfg.notificationRecipientId && typeof cfg.notificationRecipientId !== 'string') {
    errors.push('notificationRecipientId phải là chuỗi');
  }
  for (const [group, value] of Object.entries(cfg.personalizationGroups ?? {})) {
    if (typeof value !== 'boolean') errors.push(`personalizationGroups.${group} phải là true/false`);
  }
  for (const section of ['iphone', 'android', 'troubleshooting', 'ai']) {
    const g = cfg.managementGuide?.[section];
    if (g === null || g === undefined) continue;
    if (typeof g !== 'object' || !Array.isArray(g.steps) || g.steps.length === 0) {
      errors.push(`managementGuide.${section} phải có title và steps không rỗng`); continue;
    }
    checkText(g.title ?? '', `managementGuide.${section}.title`, errors);
    g.steps.forEach((t, i) => checkText(t, `managementGuide.${section}.steps[${i}]`, errors));
  }
  if (!Array.isArray(cfg.attachmentHosts)) errors.push('attachmentHosts phải là danh sách host');
  else for (const host of cfg.attachmentHosts) {
    if (typeof host !== 'string' || !/^[a-z0-9.-]+$/i.test(host) || host.includes('..')) {
      errors.push(`attachmentHosts chứa host không hợp lệ: ${String(host).slice(0, 60)}`);
    }
  }
  if (!Number.isFinite(cfg.sessionTtlMs) || cfg.sessionTtlMs <= 0) {
    errors.push('sessionTtlMs phải là số dương');
  }
  // Optional admin extras merged harmlessly: validate text shape if present.
  if (cfg.postActivationMessage !== undefined) checkText(cfg.postActivationMessage ?? '', 'postActivationMessage', errors);
  if (cfg.menuLabels !== undefined) {
    if (typeof cfg.menuLabels !== 'object' || cfg.menuLabels === null || Array.isArray(cfg.menuLabels)) {
      errors.push('menuLabels phải là object');
    } else Object.entries(cfg.menuLabels).forEach(([k, v]) => checkText(v ?? '', `menuLabels.${k}`, errors));
  }
  if (cfg.guide?.general !== undefined && cfg.guide.general !== null) {
    const g = cfg.guide.general;
    if (typeof g === 'string') checkText(g, 'guide.general', errors);
    else if (typeof g === 'object' && Array.isArray(g.steps) && g.steps.length) {
      checkText(g.title ?? '', 'guide.general.title', errors);
      g.steps.forEach((s, i) => checkText(s, `guide.general.steps[${i}]`, errors));
    } else {
      errors.push('guide.general phải có title và steps không rỗng');
    }
  }
  return errors;
}
