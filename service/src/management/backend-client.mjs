// Management BackendClient interface + contract-shaped mock.
//
// The bot never calls the provider directly. Every method goes to the
// Locket Studio backend, which owns ownership/permission checks and the
// provider key (survey §3/§5.2). All methods are async, take
// { zaloUserId, username, ... } and throw ManagementBackendError with a
// stable `code` on failure. Writes resolve ONLY after the backend/provider
// confirms; ambiguous outcomes throw code 'AMBIGUOUS'/'TIMEOUT' and must be
// shown as "Cần kiểm tra", never retried automatically.
//
// Interface (29-operation registry, contract verified 2026-12-03, plus
// Tier C music/bonus-apps which exist in code but outside the contract):
//   checkPermission({zaloUserId, username, action})
//     -> { allowed, expired, reason? }   // backend decides; expired = Gold/access expired
//   getAccount({zaloUserId, username})
//     -> { username, plan, status, active, activatedAt, expiresAt,
//          accessExpiresAt, notesCount, framesCount, eligibleTrial, eligibleBuy }
//   listNotes -> { notes: [{id, text, theme?, snow?}], pinned: {text, theme?, snow?}|null, max: 20 }
//   createNote({text, theme?, snow?}) -> { note }
//   updateNote({id, text, theme?, snow?}) -> { note }
//   deleteNote({id}) -> { ok:true }       clearNotes() -> { ok:true }
//   setNotesEffect({snow}) -> { ok:true } // snow effect for all notes
//   setPinned({text, theme?, snow?}) -> { pinned }  deletePinned() -> { ok:true }
//   setPinnedEffect({snow}) -> { ok:true }
//   listFrames -> { frames: [{id, name, shots, hasPreview, createdAt}],
//                   quota?: {limits: {1..4: n}, maxTotal, used, remaining} }
//   uploadFrame({name, shots, imageBase64}) -> { frame }   // JSON only
//   uploadFramePreview({id, previewImageBase64}) -> { ok:true, previewWarning? }
//   updateFrame({id, name}) -> { frame }  deleteFrame({id}) -> { ok:true }
//   getPreferences -> { preferences: {...} }
//   savePreferences({fields}) -> { preferences }  // ONLY requested fields
//   getAiStatus -> { configured, shared }  // NO per-user usage numbers exist
//   saveAiKey({account_id, token} | {raw}) -> { ok:true, configured }
//     // key material goes to the backend only; never log/echo/store it
//   testAiKey() -> { valid: true|false|null }  // verdict only, no key data
//   deleteAiKey() -> { ok:true }
//   clearFrames() -> { ok:true }           // delete all frames
//   getGoldDate -> { date }                saveGoldDate({date}) / resetGoldDate()
//   getDns -> { dnsUrl }                   rotateDns() -> { dnsUrl }
//   getMusic -> { fx_enabled, audio_mode, preset }        // Tier C
//   saveMusic({fields}) -> { music }                      // Tier C, read-back
//   uploadMusicDisc({fileBase64}) / uploadMusicAudio({fileBase64})  // Tier C
//   resetMusicDisc() / resetMusicAudio() -> { ok:true }   // Tier C
//   getBonusApps -> { apps: {youtube: bool|null, ...} }   // Tier C
//   setBonusApp({app, enabled}) -> { apps }               // Tier C, read-back
//
// Customer-web bot actions (separate POST actions, not management methods):
//   getOverview({zaloUserId})
//     -> { accounts: [{username, plan, active, expiresAt, accessExpiresAt}] }
//        POST 'overview'
//   getAccessCode({zaloUserId, username})
//     -> { accessCode: string|null, unavailable?: boolean }
//        POST 'access-code'; the code is shown once to the verified owner
//        in private chat after a fresh confirmation — never log/echo it
//        anywhere else, never store it in the bot.
//
// Error codes: FORBIDDEN, EXPIRED, QUOTA_FULL, BODY_TOO_LARGE,
// INVALID_IMAGE, INVALID_INPUT, NOT_FOUND, TIMEOUT, AMBIGUOUS, UNAVAILABLE.

import { BotHttpClient, BotHttpError } from '../../http/bot-client.mjs';

export class ManagementBackendError extends Error {
  constructor(code, message, status = null) {
    super(message ?? code); this.code = code; this.status = status;
  }
}

const err = (code, msg) => new ManagementBackendError(code, msg);

/**
 * In-memory mock implementing the contract shapes incl. error cases.
 * opts: {
 *   owners: { zaloUserId: [username, ...] },
 *   accounts: { username: {plan,status,active,activatedAt,expiresAt,...} },
 *   expired: [username],           // writes blocked, reads still allowed
 *   notes/frames/preferences/ai/goldDate/dns/music/bonusApps seeds per username,
 *   frameQuota: number|null,       // null = unknown (40 vs 16 conflict)
 *   failNext: { method: code },    // one-shot error injection
 * }
 * Records every call in `calls` ({method, payload}) for payload assertions.
 * Payloads recorded here are test-only; never log them in production
 * (imageBase64/dnsUrl are sensitive).
 */
export class MockManagementBackend {
  constructor(opts = {}) {
    this.owners = new Map(Object.entries(opts.owners ?? {}).map(([k, v]) => [k, new Set(v)]));
    this.expired = new Set(opts.expired ?? []);
    this.accounts = new Map(Object.entries(opts.accounts ?? {}));
    this.notes = new Map(); this.pinned = new Map(); this.frames = new Map();
    this.preferences = new Map(); this.ai = new Map(); this.goldDate = new Map();
    this.dns = new Map(); this.music = new Map(); this.bonusApps = new Map();
    for (const [u, v] of Object.entries(opts.notes ?? {})) this.notes.set(u, structuredClone(v));
    for (const [u, v] of Object.entries(opts.pinned ?? {})) this.pinned.set(u, v ? { ...v } : null);
    for (const [u, v] of Object.entries(opts.frames ?? {})) this.frames.set(u, structuredClone(v));
    for (const [u, v] of Object.entries(opts.preferences ?? {})) this.preferences.set(u, { ...v });
    for (const [u, v] of Object.entries(opts.ai ?? {})) this.ai.set(u, { ...v });
    for (const [u, v] of Object.entries(opts.goldDate ?? {})) this.goldDate.set(u, v);
    for (const [u, v] of Object.entries(opts.dns ?? {})) this.dns.set(u, v);
    for (const [u, v] of Object.entries(opts.music ?? {})) this.music.set(u, { ...v });
    for (const [u, v] of Object.entries(opts.bonusApps ?? {})) this.bonusApps.set(u, { ...v });
    this.accessCodes = new Map(Object.entries(opts.accessCodes ?? {}));
    this.accessCodeUnavailable = new Set(opts.accessCodeUnavailable ?? []);
    this.frameQuota = opts.frameQuota ?? null;
    this.failNext = { ...(opts.failNext ?? {}) };
    this.calls = [];
    this.seq = 0;
  }

  #record(method, payload) {
    this.calls.push({ method, payload: structuredClone(payload) });
    const code = this.failNext[method];
    if (code) { delete this.failNext[method]; throw err(code, `Mock lỗi ${code}`); }
  }
  #guard(zaloUserId, username, { write = false } = {}) {
    if (!this.owners.get(zaloUserId)?.has(username)) {
      throw err('FORBIDDEN', 'Username không thuộc quyền quản lý của Zalo này.');
    }
    if (write && this.expired.has(username)) {
      throw err('EXPIRED', 'Gói đã hết hạn nên chưa thể thay đổi. Bạn vẫn xem được thông tin hiện tại.');
    }
  }
  callsFor(method) { return this.calls.filter((c) => c.method === method); }

  /** Core wiring: keep mock ownership in step with the core store links. */
  syncOwnersForUser(zaloUserId, usernames) {
    this.owners.set(zaloUserId, new Set(usernames));
  }

  async checkPermission({ zaloUserId, username }) {
    this.#record('checkPermission', { zaloUserId, username });
    const allowed = Boolean(this.owners.get(zaloUserId)?.has(username));
    return { allowed, expired: this.expired.has(username), reason: allowed ? undefined : 'Chưa xác minh quyền sở hữu.' };
  }

  async getAccount({ zaloUserId, username }) {
    this.#record('getAccount', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    const a = this.accounts.get(username) ?? {};
    return {
      username, plan: a.plan ?? null, status: a.status ?? 'unknown',
      active: a.active ?? !this.expired.has(username),
      activatedAt: a.activatedAt ?? null, expiresAt: a.expiresAt ?? null,
      accessExpiresAt: a.accessExpiresAt ?? null,
      notesCount: (this.notes.get(username) ?? []).length,
      framesCount: (this.frames.get(username) ?? []).length,
      eligibleTrial: a.eligibleTrial ?? null, eligibleBuy: a.eligibleBuy ?? null,
    };
  }

  /** Overview of every username this Zalo manages (POST 'overview'). */
  async getOverview({ zaloUserId }) {
    this.#record('getOverview', { zaloUserId });
    const usernames = [...(this.owners.get(zaloUserId) ?? [])];
    return {
      accounts: usernames.map((username) => {
        const a = this.accounts.get(username) ?? {};
        return {
          username, plan: a.plan ?? null,
          active: a.active ?? !this.expired.has(username),
          expiresAt: a.expiresAt ?? null,
          accessExpiresAt: a.accessExpiresAt ?? null,
        };
      }),
    };
  }

  /** Access code for the verified owner only (POST 'access-code').
   *  Recorded payload carries no code material; the returned code must
   *  never be logged or persisted by callers. */
  async getAccessCode({ zaloUserId, username }) {
    this.#record('getAccessCode', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    const accessCode = this.accessCodes.get(username) ?? null;
    if (!accessCode || this.accessCodeUnavailable.has(username)) {
      return { accessCode: null, unavailable: true };
    }
    return { accessCode };
  }

  async listNotes({ zaloUserId, username }) {
    this.#record('listNotes', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { notes: structuredClone(this.notes.get(username) ?? []), pinned: this.pinned.get(username) ?? null, max: 20 };
  }
  async createNote({ zaloUserId, username, text, theme, snow }) {
    this.#record('createNote', { zaloUserId, username, text, theme, snow });
    this.#guard(zaloUserId, username, { write: true });
    const list = this.notes.get(username) ?? [];
    if (list.length >= 20) throw err('QUOTA_FULL', 'Đã đủ 20 ghi chú riêng. Bạn xóa bớt một ghi chú rồi thêm lại nhé.');
    if (String(text).length > 46) throw err('INVALID_INPUT', 'Ghi chú vượt 46 ký tự.');
    const note = { id: `note_${++this.seq}`, text,
      ...(theme !== undefined ? { theme } : {}), ...(snow !== undefined ? { snow } : {}) };
    list.push(note); this.notes.set(username, list);
    return { note: { ...note } };
  }
  async updateNote({ zaloUserId, username, id, text, theme, snow }) {
    this.#record('updateNote', { zaloUserId, username, id, text, theme, snow });
    this.#guard(zaloUserId, username, { write: true });
    const note = (this.notes.get(username) ?? []).find((n) => n.id === id);
    if (!note) throw err('NOT_FOUND', 'Không tìm thấy ghi chú này. Danh sách có thể đã thay đổi, bạn mở lại nhé.');
    if (String(text).length > 46) throw err('INVALID_INPUT', 'Ghi chú vượt 46 ký tự.');
    note.text = text;
    if (theme !== undefined) note.theme = theme;
    if (snow !== undefined) note.snow = snow;
    return { note: { ...note } };
  }
  async clearNotes({ zaloUserId, username }) {
    this.#record('clearNotes', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.notes.set(username, []);
    return { ok: true };
  }
  async setNotesEffect({ zaloUserId, username, snow }) {
    this.#record('setNotesEffect', { zaloUserId, username, snow });
    this.#guard(zaloUserId, username, { write: true });
    for (const note of this.notes.get(username) ?? []) note.snow = snow;
    return { ok: true };
  }
  async deleteNote({ zaloUserId, username, id }) {
    this.#record('deleteNote', { zaloUserId, username, id });
    this.#guard(zaloUserId, username, { write: true });
    const list = this.notes.get(username) ?? [];
    const i = list.findIndex((n) => n.id === id);
    if (i < 0) throw err('NOT_FOUND', 'Không tìm thấy ghi chú này. Danh sách có thể đã thay đổi, bạn mở lại nhé.');
    list.splice(i, 1);
    return { ok: true };
  }
  async setPinned({ zaloUserId, username, text, theme, snow }) {
    this.#record('setPinned', { zaloUserId, username, text, theme, snow });
    this.#guard(zaloUserId, username, { write: true });
    if (String(text).length > 46) throw err('INVALID_INPUT', 'Ghi chú ghim vượt 46 ký tự.');
    const pinned = { text, ...(theme !== undefined ? { theme } : {}),
      ...(snow !== undefined ? { snow } : {}) };
    this.pinned.set(username, pinned);
    return { pinned: { ...pinned } };
  }
  async setPinnedEffect({ zaloUserId, username, snow }) {
    this.#record('setPinnedEffect', { zaloUserId, username, snow });
    this.#guard(zaloUserId, username, { write: true });
    const pinned = this.pinned.get(username);
    if (!pinned) throw err('NOT_FOUND', 'Chưa có ghi chú ghim để đổi hiệu ứng.');
    pinned.snow = snow;
    return { ok: true };
  }
  async deletePinned({ zaloUserId, username }) {
    this.#record('deletePinned', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.pinned.set(username, null);
    return { ok: true };
  }

  async listFrames({ zaloUserId, username }) {
    this.#record('listFrames', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    const frames = structuredClone(this.frames.get(username) ?? []);
    // frameQuota option mirrors the backend contract quota; null = unknown.
    const quota = this.frameQuota === null ? undefined : {
      limits: { 1: this.frameQuota, 2: this.frameQuota, 3: this.frameQuota, 4: this.frameQuota },
      maxTotal: this.frameQuota * 4, used: frames.length,
      remaining: Math.max(0, this.frameQuota * 4 - frames.length),
    };
    return { frames, ...(quota ? { quota } : {}) };
  }
  async uploadFrame({ zaloUserId, username, name, shots, imageBase64 }) {
    this.#record('uploadFrame', { zaloUserId, username, name, shots, imageBase64 });
    this.#guard(zaloUserId, username, { write: true });
    const body = Buffer.byteLength(JSON.stringify({ name, shots, image_base64: imageBase64 ?? '' }));
    if (body > 8500) throw err('BODY_TOO_LARGE', 'Dữ liệu khung quá nặng (giới hạn khoảng 8,5 KB).');
    if (!imageBase64) throw err('INVALID_IMAGE', 'Ảnh khung không hợp lệ.');
    const list = this.frames.get(username) ?? [];
    if (this.frameQuota !== null && list.length >= this.frameQuota) {
      throw err('QUOTA_FULL', 'Đã đủ số khung cho phép. Bạn xóa bớt một khung rồi thêm lại nhé.');
    }
    const frame = { id: `frame_${++this.seq}`, name, shots, hasPreview: false, createdAt: new Date().toISOString() };
    list.push(frame); this.frames.set(username, list);
    return { frame: { ...frame } };
  }
  async uploadFramePreview({ zaloUserId, username, id, previewImageBase64 }) {
    this.#record('uploadFramePreview', { zaloUserId, username, id, previewImageBase64 });
    this.#guard(zaloUserId, username, { write: true });
    const frame = (this.frames.get(username) ?? []).find((f) => f.id === id);
    if (!frame) throw err('NOT_FOUND', 'Không tìm thấy khung này.');
    const body = Buffer.byteLength(JSON.stringify({ preview_image_base64: previewImageBase64 ?? '' }));
    if (body > 8500) throw err('BODY_TOO_LARGE', 'Ảnh xem trước quá nặng (giới hạn khoảng 8,5 KB).');
    frame.hasPreview = true;
    return { ok: true };
  }
  async updateFrame({ zaloUserId, username, id, name }) {
    this.#record('updateFrame', { zaloUserId, username, id, name });
    this.#guard(zaloUserId, username, { write: true });
    const frame = (this.frames.get(username) ?? []).find((f) => f.id === id);
    if (!frame) throw err('NOT_FOUND', 'Không tìm thấy khung này. Danh sách có thể đã thay đổi, bạn mở lại nhé.');
    frame.name = name;
    return { frame: { ...frame } };
  }
  async deleteFrame({ zaloUserId, username, id }) {
    this.#record('deleteFrame', { zaloUserId, username, id });
    this.#guard(zaloUserId, username, { write: true });
    const list = this.frames.get(username) ?? [];
    const i = list.findIndex((f) => f.id === id);
    if (i < 0) throw err('NOT_FOUND', 'Không tìm thấy khung này. Danh sách có thể đã thay đổi, bạn mở lại nhé.');
    list.splice(i, 1);
    return { ok: true };
  }

  async clearFrames({ zaloUserId, username }) {
    this.#record('clearFrames', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.frames.set(username, []);
    return { ok: true };
  }

  async getPreferences({ zaloUserId, username }) {
    this.#record('getPreferences', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { preferences: { ...(this.preferences.get(username) ?? {}) } };
  }
  async savePreferences({ zaloUserId, username, fields }) {
    this.#record('savePreferences', { zaloUserId, username, fields });
    this.#guard(zaloUserId, username, { write: true });
    const next = { ...(this.preferences.get(username) ?? {}), ...fields };
    this.preferences.set(username, next);
    return { preferences: { ...next } };
  }

  async resetPreferences({ zaloUserId, username }) {
    this.#record('resetPreferences', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.preferences.set(username, {});
    return { ok: true };
  }

  async getAiStatus({ zaloUserId, username }) {
    this.#record('getAiStatus', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    const ai = this.ai.get(username) ?? { configured: false, shared: true };
    // Deliberately no used/limit: per-user usage is not available.
    return { configured: Boolean(ai.configured), shared: ai.shared !== false };
  }
  async saveAiKey({ zaloUserId, username, account_id, token, raw }) {
    // Record shape only: key material must never land in calls/logs.
    this.#record('saveAiKey', { zaloUserId, username,
      form: raw !== undefined ? 'raw' : 'account_id+token' });
    this.#guard(zaloUserId, username, { write: true });
    const okForm = raw !== undefined
      ? (typeof raw === 'string' && raw.length >= 1 && raw.length <= 4200)
      : (/^[a-fA-F0-9]{32}$/.test(account_id ?? '') &&
         typeof token === 'string' && token.length >= 1 && token.length <= 4096);
    if (!okForm) throw err('INVALID_INPUT', 'Khóa AI chưa đúng định dạng.');
    this.ai.set(username, { configured: true, shared: false });
    return { ok: true, configured: true };
  }
  async testAiKey({ zaloUserId, username }) {
    this.#record('testAiKey', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    const ai = this.ai.get(username);
    return { valid: ai?.configured ? true : false };
  }
  async deleteAiKey({ zaloUserId, username }) {
    this.#record('deleteAiKey', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.ai.set(username, { configured: false, shared: true });
    return { ok: true };
  }

  async getGoldDate({ zaloUserId, username }) {
    this.#record('getGoldDate', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { date: this.goldDate.get(username) ?? null };
  }
  async saveGoldDate({ zaloUserId, username, date }) {
    this.#record('saveGoldDate', { zaloUserId, username, date });
    this.#guard(zaloUserId, username, { write: true });
    this.goldDate.set(username, date);
    return { date };
  }
  async resetGoldDate({ zaloUserId, username }) {
    this.#record('resetGoldDate', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    this.goldDate.set(username, null);
    return { ok: true };
  }

  async getDns({ zaloUserId, username }) {
    this.#record('getDns', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { dnsUrl: this.dns.get(username) ?? null };
  }
  async rotateDns({ zaloUserId, username }) {
    this.#record('rotateDns', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    const dnsUrl = `https://caidat.xyz/profiles/UID_DEMO/HASH_DEMO_${++this.seq}.mobileconfig`;
    this.dns.set(username, dnsUrl);
    return { dnsUrl };
  }

  async getMusic({ zaloUserId, username }) {
    this.#record('getMusic', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { ...(this.music.get(username) ?? { fx_enabled: false, audio_mode: 'auto', preset: null }) };
  }
  async saveMusic({ zaloUserId, username, fields }) {
    this.#record('saveMusic', { zaloUserId, username, fields });
    this.#guard(zaloUserId, username, { write: true });
    const next = { ...(this.music.get(username) ?? { fx_enabled: false, audio_mode: 'auto', preset: null }), ...fields };
    this.music.set(username, next);
    return { music: { ...next } };
  }

  async uploadMusicDisc({ zaloUserId, username, fileBase64 }) {
    this.#record('uploadMusicDisc', { zaloUserId, username, fileBase64 });
    this.#guard(zaloUserId, username, { write: true });
    if (!fileBase64) throw err('INVALID_IMAGE', 'Ảnh đĩa nhạc không hợp lệ.');
    const music = this.music.get(username) ?? { fx_enabled: false, audio_mode: 'auto', preset: null };
    music.disc = true; this.music.set(username, music);
    return { ok: true };
  }
  async uploadMusicAudio({ zaloUserId, username, fileBase64 }) {
    this.#record('uploadMusicAudio', { zaloUserId, username, fileBase64 });
    this.#guard(zaloUserId, username, { write: true });
    if (!fileBase64) throw err('INVALID_INPUT', 'Tệp âm thanh không hợp lệ.');
    const music = this.music.get(username) ?? { fx_enabled: false, audio_mode: 'auto', preset: null };
    music.audio = true; this.music.set(username, music);
    return { ok: true };
  }
  async resetMusicDisc({ zaloUserId, username }) {
    this.#record('resetMusicDisc', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    const music = this.music.get(username);
    if (music) delete music.disc;
    return { ok: true };
  }
  async resetMusicAudio({ zaloUserId, username }) {
    this.#record('resetMusicAudio', { zaloUserId, username });
    this.#guard(zaloUserId, username, { write: true });
    const music = this.music.get(username);
    if (music) delete music.audio;
    return { ok: true };
  }

  async getBonusApps({ zaloUserId, username }) {
    this.#record('getBonusApps', { zaloUserId, username });
    this.#guard(zaloUserId, username);
    return { apps: { youtube: null, spotify: null, soundcloud: null, wink: null, duolingo: null, ...(this.bonusApps.get(username) ?? {}) } };
  }
  async setBonusApp({ zaloUserId, username, app, enabled }) {
    this.#record('setBonusApp', { zaloUserId, username, app, enabled });
    this.#guard(zaloUserId, username, { write: true });
    const apps = { youtube: null, spotify: null, soundcloud: null, wink: null, duolingo: null, ...(this.bonusApps.get(username) ?? {}) };
    apps[app] = enabled;
    this.bonusApps.set(username, apps);
    return { apps: { ...apps } };
  }
}

// Methods dispatched through POST 'management' {method, params}. The
// customer allowlist (METHOD_ALIASES/MANAGEMENT_OPS in zalo-bot-api.ts)
// has NO checkPermission/getAccount entry: those are the separate
// 'check-permission'/'account' actions below. Routing them through
// 'management' returns UNSUPPORTED for every verified username.
export const MANAGEMENT_METHODS = [
  'listNotes', 'createNote', 'updateNote',
  'deleteNote', 'clearNotes', 'setNotesEffect', 'setPinned', 'deletePinned',
  'setPinnedEffect', 'listFrames', 'uploadFrame', 'clearFrames',
  'uploadFramePreview', 'updateFrame', 'deleteFrame', 'getPreferences',
  'savePreferences', 'resetPreferences', 'getAiStatus', 'saveAiKey',
  'testAiKey', 'deleteAiKey',
  'getGoldDate', 'saveGoldDate', 'resetGoldDate', 'getDns', 'rotateDns',
  'getMusic', 'saveMusic', 'uploadMusicDisc', 'uploadMusicAudio',
  'resetMusicDisc', 'resetMusicAudio', 'getBonusApps', 'setBonusApp',
];
const MANAGEMENT_WRITES = new Set([
  'createNote', 'updateNote', 'deleteNote', 'clearNotes', 'setNotesEffect',
  'setPinned', 'deletePinned', 'setPinnedEffect',
  'uploadFrame', 'uploadFramePreview', 'updateFrame', 'deleteFrame', 'clearFrames',
  'savePreferences', 'resetPreferences', 'saveAiKey', 'testAiKey',
  'deleteAiKey', 'saveGoldDate',
  'resetGoldDate', 'rotateDns', 'saveMusic', 'uploadMusicDisc',
  'uploadMusicAudio', 'resetMusicDisc', 'resetMusicAudio', 'setBonusApp',
]);

/**
 * HTTP management backend: POST {BOT_BACKEND_URL}/api/bot/management
 * { method, params } with the signed bot-token contract
 * (docs/INTEGRATION.md). Write failures with unknown outcome map to
 * ManagementBackendError AMBIGUOUS ("Cần kiểm tra", never auto-retried);
 * the backend decides permission/expiry and never returns raw provider
 * codes or secrets.
 */
export class HttpManagementBackend {
  constructor({ baseUrl, token, client, fetchImpl, timeoutMs, now, nonceFn } = {}) {
    this.client = client ?? new BotHttpClient({ baseUrl, token, fetchImpl, timeoutMs, now, nonceFn });
    for (const method of MANAGEMENT_METHODS) {
      this[method] = (params = {}) => this.#call(method, params);
    }
    // Customer-web bot actions: direct POST actions, reads only (never
    // ambiguous-write handling, never auto-retried by this client).
    // Bodies are strict-schema on the customer side: send exactly the
    // allowed fields, nothing else.
    this.checkPermission = async ({ zaloUserId, username, action } = {}) => {
      try {
        const data = await this.#callAction('check-permission',
          { zaloUserId, username, ...(action ? { action } : {}) });
        return {
          allowed: Boolean(data?.allowed),
          expired: Boolean(data?.expired),
          ...(data?.reason ? { reason: data.reason } : {}),
        };
      } catch (e) {
        if (e?.code === 'FORBIDDEN') return { allowed: false, expired: false };
        throw e;
      }
    };
    this.getAccount = ({ zaloUserId, username } = {}) =>
      this.#callAction('account', { zaloUserId, username });
    this.getOverview = ({ zaloUserId } = {}) => this.#callAction('overview', { zaloUserId });
    this.getAccessCode = ({ zaloUserId, username } = {}) =>
      this.#callAction('access-code', { zaloUserId, username });
  }

  async #call(method, params) {
    try {
      return await this.client.post('management', { method, params },
        { ambiguousOnFailure: MANAGEMENT_WRITES.has(method) });
    } catch (e) {
      if (e instanceof BotHttpError) throw new ManagementBackendError(e.code, e.message, e.status);
      throw e;
    }
  }

  async #callAction(action, body) {
    try {
      return await this.client.post(action, body);
    } catch (e) {
      if (e instanceof BotHttpError) throw new ManagementBackendError(e.code, e.message, e.status);
      throw e;
    }
  }
}
