// Validation for in-bot Locket management. Limits mirror the verified
// contract / web code (survey 16/12/2026); where the provider limit is
// ambiguous we validate conservatively and surface API errors precisely.

export const NOTE_MAX_COUNT = 20;
export const NOTE_MAX_CHARS = 46; // counting unit unverified: UTF-16 units (web code)
export const FRAME_BODY_LIMIT_BYTES = 8500; // probed JSON body budget ~8.5 KB
export const FRAME_MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024; // contract asset cap
export const FRAME_REQUIRED_SIZE = 1080; // web code requires exactly 1080x1080

export function validateNoteText(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, error: 'Ghi chú đang trống. Bạn nhập nội dung ghi chú nhé.' };
  // Conservative: UTF-16 length, same as web validation. Emoji/combining
  // marks may count more than 1; the provider unit is unverified.
  if (text.length > NOTE_MAX_CHARS) {
    return {
      ok: false,
      error: `Ghi chú dài ${text.length} ký tự, vượt giới hạn ${NOTE_MAX_CHARS} ký tự. ` +
        'Lưu ý: emoji và dấu có thể bị tính nhiều hơn 1 ký tự. Bạn rút ngắn rồi gửi lại nhé.',
    };
  }
  return { ok: true, text };
}

/** Parse DD/MM/YYYY into ISO yyyy-mm-dd. Real calendar dates only. */
export function parseDateVN(raw, { minYear = 1970, maxYear = 2100 } = {}) {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return { ok: false, error: 'Ngày chưa đúng định dạng. Bạn nhập theo mẫu ngày/tháng/năm, ví dụ 14/02/2024 nhé.' };
  const [, d, mo, y] = m.map(Number);
  if (y < minYear || y > maxYear) return { ok: false, error: `Năm phải từ ${minYear} đến ${maxYear}. Bạn kiểm tra lại nhé.` };
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: 'Ngày này không tồn tại trên lịch. Bạn kiểm tra lại ngày/tháng nhé.' };
  }
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { ok: true, iso, display: `${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${y}` };
}

export function formatDateVN(iso) {
  if (!iso) return 'Chưa có số liệu';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
}

/** Format ISO timestamp in Asia/Ho_Chi_Minh. */
export function formatTimeVN(iso) {
  if (!iso) return 'Chưa có số liệu';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d) + ' (giờ Việt Nam)';
}

export const WIDGET_MODES = ['auto', 'love', 'birthday', 'tet', 'custom', 'holiday'];
export const WIDGET_THEMES = ['auto', 'rose', 'dark', 'neon', 'royal', 'ocean'];
export const COUNT_PRESETS = ['default', 'fast', 'royal', 'love', 'cute'];
export const REACTION_PRESETS = ['default', 'love', 'genz', 'cute', 'vip', 'tet'];
export const STREAK_STYLES = ['hourglass_spinning', 'hourglass', 'flame'];
export const MUSIC_AUDIO_MODES = ['auto', 'off', 'preset', 'custom'];
export const MUSIC_PRESETS = ['lofi', 'synth', 'musicbox'];
export const BONUS_APPS = [
  { id: 'youtube', label: 'YouTube' }, { id: 'spotify', label: 'Spotify' },
  { id: 'soundcloud', label: 'SoundCloud' }, { id: 'wink', label: 'Wink' },
  { id: 'duolingo', label: 'Duolingo' },
];

const PREF_ENUMS = {
  widget_mode: WIDGET_MODES, widget_theme: WIDGET_THEMES, count_preset: COUNT_PRESETS,
  reaction_preset: REACTION_PRESETS, streak_style: STREAK_STYLES,
};
const PREF_DATES = ['birthday', 'love_date', 'custom_event_date'];
const PREF_TEXTS = ['birthday_name', 'love_partner', 'custom_event_title'];

/** Validate a single-field preferences update. Returns {ok, fields} or error. */
export function validatePreferenceField(field, value) {
  if (PREF_ENUMS[field]) {
    if (!PREF_ENUMS[field].includes(value)) {
      return { ok: false, error: `Giá trị chưa hợp lệ. Các lựa chọn được hỗ trợ: ${PREF_ENUMS[field].join(', ')}.` };
    }
    return { ok: true, fields: { [field]: value } };
  }
  if (PREF_DATES.includes(field)) {
    const p = parseDateVN(value);
    return p.ok ? { ok: true, fields: { [field]: p.iso } } : p;
  }
  if (PREF_TEXTS.includes(field)) {
    const text = String(value ?? '').trim();
    if (!text) return { ok: false, error: 'Nội dung đang trống. Bạn nhập lại nhé.' };
    if (text.length > 200) return { ok: false, error: 'Nội dung tối đa 200 ký tự. Bạn rút ngắn nhé.' };
    return { ok: true, fields: { [field]: text } };
  }
  if (field === 'tet_countdown') {
    if (typeof value !== 'boolean') return { ok: false, error: 'Bạn chọn bật hoặc tắt nhé.' };
    return { ok: true, fields: { tet_countdown: value } };
  }
  return { ok: false, error: 'Trường này không được hỗ trợ chỉnh trong bot.' };
}

/**
 * Inspect PNG bytes (header only, never executes/decodes fully).
 * Returns {ok, width, height, colorType, hasAlpha, bitDepth} or {ok:false,error}.
 * Alpha: color types 4 (gray+alpha) and 6 (RGBA), or a tRNS chunk.
 * Palette PNGs (type 3) are rejected by the provider (frame_empty_art)
 * even with tRNS in probes, so they are reported as no usable alpha.
 */
export function inspectPng(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 33 || sig.some((v, i) => b[i] !== v)) {
    return { ok: false, error: 'File không phải ảnh PNG hợp lệ. Khung Photobooth cần file PNG gốc; ảnh chụp/gửi qua Zalo thường bị đổi thành JPG nên không dùng được. Bạn gửi file PNG gốc (gửi dạng file, không gửi dạng ảnh) nhé.' };
  }
  const u32 = (o) => (b[o] * 2 ** 24 + b[o + 1] * 2 ** 16 + b[o + 2] * 2 ** 8 + b[o + 3]) >>> 0;
  // IHDR must be first chunk at offset 8: length(4) type(4) data(13)
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') {
    return { ok: false, error: 'File PNG bị hỏng (thiếu phần đầu IHDR). Bạn xuất lại file PNG rồi gửi nhé.' };
  }
  const width = u32(16); const height = u32(20);
  const bitDepth = b[24]; const colorType = b[25];
  let hasTrns = false;
  let off = 8;
  while (off + 12 <= b.length) {
    const len = u32(off);
    const type = String.fromCharCode(b[off + 4], b[off + 5], b[off + 6], b[off + 7]);
    if (type === 'tRNS') hasTrns = true;
    if (type === 'IEND' || len > b.length) break;
    off += 12 + len;
  }
  const hasAlpha = colorType === 4 || colorType === 6 || (hasTrns && colorType !== 3);
  return { ok: true, width, height, colorType, bitDepth, hasAlpha, palette: colorType === 3 };
}

/** Estimated JSON body bytes for frames.upload {name, shots, image_base64}. */
export function frameBodyBytes({ name, shots, imageBytes }) {
  const b64 = Math.ceil(imageBytes / 3) * 4;
  return Buffer.byteLength(JSON.stringify({ name, shots, image_base64: '' })) + b64;
}

/**
 * Full frame validation per web rules + probed body budget.
 * Never mangles the image: rejects with the exact fix needed.
 */
export function validateFrameImage(bytes, { name = 'khung', shots = 1 } = {}) {
  const size = bytes?.length ?? 0;
  if (!size) return { ok: false, error: 'Mình chưa nhận được file ảnh. Bạn gửi lại file PNG nhé.' };
  if (size > FRAME_MAX_DOWNLOAD_BYTES) {
    return { ok: false, error: `File nặng ${(size / 1024 / 1024).toFixed(1)} MB, vượt giới hạn 8 MB. Bạn giảm dung lượng file rồi gửi lại nhé.` };
  }
  const info = inspectPng(bytes);
  if (!info.ok) return info;
  if (info.width !== FRAME_REQUIRED_SIZE || info.height !== FRAME_REQUIRED_SIZE) {
    return { ok: false, error: `Ảnh hiện là ${info.width}×${info.height}, khung cần đúng ${FRAME_REQUIRED_SIZE}×${FRAME_REQUIRED_SIZE}. Bạn xuất lại ảnh đúng kích thước này (giữ nền trong suốt) rồi gửi dạng file nhé.` };
  }
  if (!info.hasAlpha) {
    return { ok: false, error: info.palette
      ? 'Ảnh PNG dạng palette (màu rút gọn) bị hệ thống từ chối vì không có kênh trong suốt thật. Bạn xuất lại PNG RGBA có nền trong suốt (transparent) nhé.'
      : 'Ảnh chưa có nền trong suốt (kênh alpha). Khung Photobooth cần PNG nền trong suốt để lộ ảnh chụp bên dưới. Bạn xuất lại PNG RGBA transparent nhé.' };
  }
  const body = frameBodyBytes({ name, shots, imageBytes: size });
  if (body > FRAME_BODY_LIMIT_BYTES) {
    return { ok: false, error: `File PNG ${(size / 1024).toFixed(1)} KB quá nặng: dữ liệu gửi đi khoảng ${(body / 1024).toFixed(1)} KB, vượt giới hạn khoảng 8,5 KB của hệ thống nên sẽ bị từ chối. Chỉ khung phẳng, ít chi tiết, nhiều vùng trong suốt mới đủ nhẹ (khoảng dưới 6 KB). Bạn đơn giản hóa khung/xuất nén mạnh hơn, hoặc dùng website để được hướng dẫn thêm. Mình không tự sửa/thu nhỏ ảnh của bạn.` };
  }
  return { ok: true, info, bodyBytes: body, fileBytes: size };
}

/** Preview/icon image: PNG/JPG/WEBP by magic bytes, same body budget. */
export function validatePreviewImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (!b.length) return { ok: false, error: 'Mình chưa nhận được file ảnh xem trước. Bạn gửi lại nhé.' };
  if (b.length > FRAME_MAX_DOWNLOAD_BYTES) return { ok: false, error: 'Ảnh xem trước vượt giới hạn 8 MB. Bạn giảm dung lượng rồi gửi lại nhé.' };
  const isPng = b[0] === 0x89 && b[1] === 0x50;
  const isJpg = b[0] === 0xff && b[1] === 0xd8;
  const isWebp = String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP';
  if (!isPng && !isJpg && !isWebp) {
    return { ok: false, error: 'Ảnh xem trước cần định dạng PNG, JPG hoặc WEBP. Bạn gửi lại đúng định dạng nhé.' };
  }
  const body = Buffer.byteLength(JSON.stringify({ preview_image_base64: '' })) + Math.ceil(b.length / 3) * 4;
  if (body > FRAME_BODY_LIMIT_BYTES) {
    return { ok: false, error: `Ảnh xem trước quá nặng (dữ liệu gửi đi khoảng ${(body / 1024).toFixed(1)} KB, giới hạn khoảng 8,5 KB). Bạn dùng ảnh icon nhỏ, phẳng, khoảng dưới 6 KB nhé.` };
  }
  return { ok: true, format: isPng ? 'PNG' : isJpg ? 'JPG' : 'WEBP', bodyBytes: body, fileBytes: b.length };
}

const PRIVATE_HOST = /^(localhost|.*\.local|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?|\[?fe80:)/i;

/**
 * SSRF guard for attachment downloads: only HTTPS URLs handed over by the
 * Zalo adapter, optionally restricted to configured hosts. Arbitrary URLs
 * typed by customers are never fetched.
 */
export function validateAttachmentUrl(url, { allowedHosts = [] } = {}) {
  let u;
  try { u = new URL(String(url)); } catch { return { ok: false, error: 'Đường dẫn file không hợp lệ.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'Chỉ nhận file qua kết nối https an toàn.' };
  if (u.username || u.password) return { ok: false, error: 'Đường dẫn file không hợp lệ.' };
  if (PRIVATE_HOST.test(u.hostname)) return { ok: false, error: 'Đường dẫn file không hợp lệ.' };
  if (allowedHosts.length && !allowedHosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    return { ok: false, error: 'File không đến từ nguồn Zalo được phép nên mình không tải. Bạn gửi file trực tiếp trong cuộc trò chuyện này nhé.' };
  }
  return { ok: true, url: u.toString() };
}
