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
  if (!text) return { ok: false, error: 'Ghi chú chưa có nội dung. Bạn nhập nội dung muốn lưu.' };
  // Conservative: UTF-16 length, same as web validation. Emoji/combining
  // marks may count more than 1; the provider unit is unverified.
  if (text.length > NOTE_MAX_CHARS) {
    return {
      ok: false,
      error: `Nội dung có ${text.length} ký tự, vượt giới hạn ${NOTE_MAX_CHARS} ký tự. Bạn rút ngắn rồi gửi lại. ` +
        'Một số ký tự đặc biệt có thể được hệ thống tính khác với số bạn nhìn thấy.',
    };
  }
  return { ok: true, text };
}

/** Parse DD/MM/YYYY into ISO yyyy-mm-dd. Real calendar dates only. */
export function parseDateVN(raw, { minYear = 1970, maxYear = 2100 } = {}) {
  const m = String(raw ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return { ok: false, error: 'Nhập ngày theo mẫu ngày/tháng/năm, ví dụ 14/02/2024.' };
  const [, d, mo, y] = m.map(Number);
  if (y < minYear || y > maxYear) return { ok: false, error: `Năm cần nằm trong khoảng ${minYear}–${maxYear}. Bạn kiểm tra lại.` };
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return { ok: false, error: 'Ngày bạn nhập không tồn tại. Hãy kiểm tra ngày, tháng và năm.' };
  }
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { ok: true, iso, display: `${String(d).padStart(2, '0')}/${String(mo).padStart(2, '0')}/${y}` };
}

export function formatDateVN(iso) {
  if (!iso) return 'Chưa có thông tin';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
}

/** Format ISO timestamp in Asia/Ho_Chi_Minh. */
export function formatTimeVN(iso) {
  if (!iso) return 'Chưa có thông tin';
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
  streak_style: STREAK_STYLES,
};
const PREF_DATES = ['birthday', 'love_date', 'custom_event_date'];
const PREF_TEXTS = ['birthday_name', 'love_partner', 'custom_event_title'];

/** Validate a single-field preferences update. Returns {ok, fields} or error. */
export function validatePreferenceField(field, value) {
  if (field === 'reaction_preset') {
    if (REACTION_PRESETS.includes(value)) return { ok: true, fields: { reaction_preset: value } };
    const v = validateEmojiSet(value);
    return v.ok ? { ok: true, fields: { reaction_preset: v.value } } : v;
  }
  if (PREF_ENUMS[field]) {
    if (!PREF_ENUMS[field].includes(value)) {
      return { ok: false, error: `Giá trị chưa phù hợp. Bạn chọn một trong các giá trị: ${PREF_ENUMS[field].join(', ')}.` };
    }
    return { ok: true, fields: { [field]: value } };
  }
  if (PREF_DATES.includes(field)) {
    const p = parseDateVN(value);
    return p.ok ? { ok: true, fields: { [field]: p.iso } } : p;
  }
  if (PREF_TEXTS.includes(field)) {
    const text = String(value ?? '').trim();
    if (!text) return { ok: false, error: 'Nội dung đang trống. Bạn nhập thông tin muốn đặt.' };
    if (text.length > 200) return { ok: false, error: 'Nội dung vượt giới hạn 200 ký tự. Bạn rút ngắn rồi gửi lại.' };
    return { ok: true, fields: { [field]: text } };
  }
  if (field === 'tet_countdown') {
    if (typeof value !== 'boolean') return { ok: false, error: 'Chọn 1 để bật hoặc 2 để tắt.' };
    return { ok: true, fields: { tet_countdown: value } };
  }
  return { ok: false, error: 'Mục này chưa chỉnh được trong bot. Bạn có thể mở website nếu được hỗ trợ hoặc liên hệ admin.' };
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
    return { ok: false, error: 'Khung ảnh cần tệp PNG hợp lệ. Bạn gửi PNG gốc dưới dạng tệp; ảnh gửi ở chế độ ảnh có thể bị đổi định dạng.' };
  }
  const u32 = (o) => (b[o] * 2 ** 24 + b[o + 1] * 2 ** 16 + b[o + 2] * 2 ** 8 + b[o + 3]) >>> 0;
  // IHDR must be first chunk at offset 8: length(4) type(4) data(13)
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') {
    return { ok: false, error: 'Chưa đọc được tệp PNG này. Bạn xuất lại ảnh PNG rồi gửi lại.' };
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
  if (!size) return { ok: false, error: 'Chưa nhận được tệp. Bạn chọn gửi dưới dạng tệp, rồi gửi lại ảnh gốc.' };
  if (size > FRAME_MAX_DOWNLOAD_BYTES) {
    return { ok: false, error: `Tệp có dung lượng ${(size / 1024 / 1024).toFixed(1)} MB, vượt giới hạn nhận 8 MB. Bạn giảm dung lượng hoặc chọn tệp khác.` };
  }
  const info = inspectPng(bytes);
  if (!info.ok) return info;
  if (info.width !== FRAME_REQUIRED_SIZE || info.height !== FRAME_REQUIRED_SIZE) {
    return { ok: false, error: `Ảnh hiện có kích thước ${info.width} × ${info.height} px. Khung cần ${FRAME_REQUIRED_SIZE} × ${FRAME_REQUIRED_SIZE} px. Bạn xuất lại đúng kích thước rồi gửi.` };
  }
  if (!info.hasAlpha) {
    return { ok: false, error: info.palette
      ? 'Kiểu PNG này chưa phù hợp với yêu cầu tải lên. Bạn xuất lại PNG RGBA có vùng trong suốt rồi gửi lại.'
      : 'Ảnh chưa có kênh trong suốt phù hợp. Vui lòng xuất PNG RGBA, giữ các ô chụp ảnh trong suốt.' };
  }
  const body = frameBodyBytes({ name, shots, imageBytes: size });
  if (body > FRAME_BODY_LIMIT_BYTES) {
    return { ok: false, error: `Tệp khung hiện vượt giới hạn dữ liệu tải lên. Dung lượng tệp: ${(size / 1024).toFixed(1)} KB; dữ liệu gửi đi: ${(body / 1024).toFixed(1)} KB; giới hạn: ${(FRAME_BODY_LIMIT_BYTES / 1024).toFixed(1)} KB. Bạn có thể tối ưu tệp hoặc liên hệ hỗ trợ.` };
  }
  return { ok: true, info, bodyBytes: body, fileBytes: size };
}

/** Preview/icon image: PNG/JPG/WEBP by magic bytes, same body budget. */
export function validatePreviewImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (!b.length) return { ok: false, error: 'Chưa nhận được ảnh xem trước. Bạn gửi ảnh dưới dạng tệp để tiếp tục.' };
  if (b.length > FRAME_MAX_DOWNLOAD_BYTES) return { ok: false, error: 'Ảnh xem trước vượt giới hạn nhận 8 MB. Bạn giảm dung lượng rồi gửi lại.' };
  const isPng = b[0] === 0x89 && b[1] === 0x50;
  const isJpg = b[0] === 0xff && b[1] === 0xd8;
  const isWebp = String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP';
  if (!isPng && !isJpg && !isWebp) {
    return { ok: false, error: 'Ảnh xem trước cần là PNG, JPG hoặc WEBP. Bạn chọn đúng tệp rồi gửi lại.' };
  }
  const body = Buffer.byteLength(JSON.stringify({ preview_image_base64: '' })) + Math.ceil(b.length / 3) * 4;
  if (body > FRAME_BODY_LIMIT_BYTES) {
    return { ok: false, error: `Ảnh xem trước vượt giới hạn tải lên ${(FRAME_BODY_LIMIT_BYTES / 1024).toFixed(1)} KB. Dữ liệu hiện tại: ${(body / 1024).toFixed(1)} KB. Bạn tối ưu ảnh rồi gửi lại.` };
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
  try { u = new URL(String(url)); } catch { return { ok: false, error: 'Chưa mở được tệp từ liên kết này. Bạn gửi tệp trực tiếp trong cuộc trò chuyện.' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'Liên kết tệp chưa được hỗ trợ. Vui lòng gửi tệp trực tiếp trong cuộc trò chuyện.' };
  if (u.username || u.password) return { ok: false, error: 'Chưa mở được tệp từ liên kết này. Bạn gửi tệp trực tiếp trong cuộc trò chuyện.' };
  if (PRIVATE_HOST.test(u.hostname)) return { ok: false, error: 'Chưa mở được tệp từ liên kết này. Bạn gửi tệp trực tiếp trong cuộc trò chuyện.' };
  if (allowedHosts.length && !allowedHosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    return { ok: false, error: 'Bot chỉ nhận tệp từ nguồn được hỗ trợ. Bạn gửi tệp trực tiếp trong cuộc trò chuyện này.' };
  }
  return { ok: true, url: u.toString() };
}

// Note background themes from the verified contract presets (23 themes,
// contract 2026-12-03) plus 'random' (Tier B, accepted by web validation).
export const NOTE_THEMES = [
  { id: 'lavender', label: 'Tím Lavender' }, { id: 'rose', label: 'Hồng Rose' },
  { id: 'mint', label: 'Bạc Hà' }, { id: 'sunset', label: 'Hoàng Hôn' },
  { id: 'sky', label: 'Xanh Da Trời' }, { id: 'gold', label: 'Vàng Hổ Phách' },
  { id: 'neon_cyber', label: 'Đêm Neon Cyan' }, { id: 'midnight_plum', label: 'Tím Mận Neon' },
  { id: 'ocean_teal', label: 'Biển Sâu Ngọc' }, { id: 'royal_velvet', label: 'Tím Hoàng Gia' },
  { id: 'ruby_night', label: 'Đỏ Ruby Đêm' }, { id: 'deep_indigo', label: 'Xanh Đại Dương' },
  { id: 'olive_gold', label: 'Rêu Ánh Kim' }, { id: 'warm_amber', label: 'Cam Hổ Phách' },
  { id: 'pastel_blossom', label: 'Pastel Hoa Anh Đào' }, { id: 'mint_breeze', label: 'Pastel Bạc Hà' },
  { id: 'peach_blush', label: 'Pastel Đào Sữa' }, { id: 'lavender_mist', label: 'Pastel Sương Tím' },
  { id: 'sakura_silk', label: 'Hồng Lụa Sakura' }, { id: 'cobalt_dusk', label: 'Xanh Cobalt Đêm' },
  { id: 'snow_xmas', label: 'Tuyết rơi · Thông Noel' }, { id: 'snow_ice', label: 'Tuyết rơi · Băng giá' },
  { id: 'snow_santa', label: 'Tuyết rơi · Đỏ Giáng sinh' },
  { id: 'random', label: 'Ngẫu nhiên' },
];
export const noteThemeLabel = (id) => NOTE_THEMES.find((t) => t.id === id)?.label ?? id ?? 'Chưa đặt';

/**
 * Custom Reaction emoji set, mirroring web validation (validEmojiSet):
 * 4–6 emoji separated by spaces, each a single grapheme that is pictographic.
 */
export function validateEmojiSet(raw) {
  const value = String(raw ?? '').trim().replace(/\s+/gu, ' ');
  const parts = value ? value.split(' ') : [];
  const segmenter = new Intl.Segmenter('vi', { granularity: 'grapheme' });
  const ok = parts.length >= 4 && parts.length <= 6 && parts.every((p) =>
    [...segmenter.segment(p)].length === 1 &&
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(p));
  if (!ok) {
    return {
      ok: false,
      error: 'Bộ biểu cảm cần gồm 4–6 emoji, mỗi emoji cách nhau một khoảng trắng. ' +
        'Ví dụ: ❤️ 😍 🔥 ✨. Bạn gửi lại nhé.',
    };
  }
  return { ok: true, value };
}

// Music disc/audio upload (Tier C, outside the verified contract): the web
// caps uploads at 4 MB; the provider's own limit (docs say 8 MB) and whether
// the upload shows in Locket are unverified, so the bot mirrors the web cap
// and says so instead of promising display.
export const MUSIC_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;

/** Magic-byte format check mirroring web musicFileKind. kind: 'disc'|'audio'. */
export function validateMusicFile(bytes, kind) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  if (!b.length) return { ok: false, error: 'Chưa nhận được tệp. Bạn gửi tệp trực tiếp trong cuộc trò chuyện này nhé.' };
  if (b.length > MUSIC_UPLOAD_MAX_BYTES) {
    return {
      ok: false,
      error: `Tệp có dung lượng ${(b.length / 1024 / 1024).toFixed(1)} MB, vượt giới hạn nhận 4 MB. ` +
        'Bạn chọn ảnh nhẹ hơn hoặc đoạn nhạc ngắn hơn rồi gửi lại.',
    };
  }
  const text = (a, z) => String.fromCharCode(...b.slice(a, z));
  if (kind === 'disc') {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ok: true, format: 'JPG' };
    if (b[0] === 0x89 && text(1, 4) === 'PNG') return { ok: true, format: 'PNG' };
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return { ok: true, format: 'WEBP' };
    if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return { ok: true, format: 'GIF' };
    return { ok: false, error: 'Ảnh đĩa nhạc cần là JPG, PNG, WEBP hoặc GIF. Bạn chọn đúng tệp rồi gửi lại nhé.' };
  }
  if (text(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 6) !== 0)) return { ok: true, format: 'MP3' };
  if (text(4, 8) === 'ftyp') return { ok: true, format: 'M4A' };
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return { ok: true, format: 'AAC' };
  if (text(0, 4) === 'OggS') return { ok: true, format: 'OGG' };
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE') return { ok: true, format: 'WAV' };
  return { ok: false, error: 'Âm thanh đĩa nhạc cần là MP3, M4A, AAC, OGG hoặc WAV. Bạn chọn đúng tệp rồi gửi lại nhé.' };
}

// AI key attach in chat (owner approved 2026-12-16). Mirrors the web
// aiSchema: account_id 32 hex + token (1–4096), or raw (1–4200). Error
// messages never echo the submitted value.
export function validateAiAccountId(raw) {
  const value = String(raw ?? '').trim();
  if (!/^[a-fA-F0-9]{32}$/.test(value)) {
    return { ok: false, error: 'Account ID chưa đúng định dạng: cần đúng 32 ký tự gồm chữ a–f và số. Bạn kiểm tra và gửi lại nhé.' };
  }
  return { ok: true, value };
}
export function validateAiToken(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 4096 || /\s/.test(value)) {
    return { ok: false, error: 'Token chưa đúng định dạng: gửi đúng một dòng token, không kèm khoảng trắng hay chữ khác. Bạn gửi lại nhé.' };
  }
  return { ok: true, value };
}
export function validateAiRawKey(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value.length > 4200) {
    return { ok: false, error: 'Khóa dạng raw chưa đúng định dạng: gửi đúng một tin chứa khóa, không kèm chữ khác. Bạn gửi lại nhé.' };
  }
  return { ok: true, value };
}
/** Masked label for confirmations: at most last 4 of account id, never token. */
export function maskAiKeyLabel(input) {
  if (input?.account_id) return `Account ID ••••${String(input.account_id).slice(-4)}`;
  return 'Khóa dạng raw (đã ẩn)';
}
