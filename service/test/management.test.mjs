// In-bot Locket management tests (node:test, mocks only — no Zalo, no live API).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManagementHandler } from '../src/management/handler.mjs';
import { MockManagementBackend } from '../src/management/backend-client.mjs';
import { validateFrameImage, inspectPng } from '../src/management/validate.mjs';
import { DEFAULT_MANAGEMENT_GUIDE } from '../src/management/guide.mjs';

const U = 'zalo-1';
const NAME = 'hina.test';
const join = (r) => (r ?? []).join('\n');

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
}
function makePng({ w = 1080, h = 1080, colorType = 6, pad = 0, trns = false } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = colorType;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (trns) parts.push(chunk('tRNS', Buffer.alloc(6)));
  parts.push(chunk('IDAT', Buffer.alloc(pad)), chunk('IEND', Buffer.alloc(0)));
  return new Uint8Array(Buffer.concat(parts));
}

function setup({ backendOpts = {}, config = {}, links, downloader, logs = [] } = {}) {
  const backend = new MockManagementBackend({
    owners: { [U]: [NAME] },
    accounts: { [NAME]: { plan: 'trial', status: 'active', active: true, activatedAt: '2026-12-16T01:00:00Z', expiresAt: '2026-12-17T01:00:00Z' } },
    dns: { [NAME]: 'https://caidat.xyz/profiles/UID_DEMO/HASH_DEMO.mobileconfig' },
    ...backendOpts,
  });
  const handler = new ManagementHandler({
    backend,
    config: {
      customerSiteUrl: 'https://hinalkg12.vercel.app',
      managementGuide: DEFAULT_MANAGEMENT_GUIDE,
      attachmentHosts: ['files.zalo.example'],
      ...config,
    },
    linksFor: () => links ?? [{ username: NAME }],
    logger: { info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta)}`) },
    downloader: downloader ?? (async () => makePng()),
  });
  let seq = 0;
  const say = (text, extra = {}) => handler.handle({ eventId: `e${++seq}`, zaloUserId: U, text, ...extra });
  const toMenu = async () => { await handler.start(U); await say('2'); };
  return { backend, handler, say, toMenu, logs };
}

// Menu indices (all groups enabled): 1 account 2 notes 3 frames 4 widget
// 5 reaction 6 streak 7 goldDate 8 ai 9 dns 10 music 11 bonus 12 guide 13 unsupported

test('entry: choose username, website/in-bot/guide choice, username always shown', async () => {
  const { handler, say } = setup({ links: [{ username: NAME }, { username: 'other.name' }] });
  let r = join(await handler.start(U));
  assert.match(r, /chọn username/); assert.match(r, /hina\.test/); assert.match(r, /other\.name/);
  r = join(await say('1'));
  assert.match(r, /Username đang quản lý: hina\.test/);
  assert.match(r, /trên website/); assert.match(r, /trong bot/); assert.match(r, /hướng dẫn cài Gold/);
  r = join(await say('1')); // website
  assert.match(r, /https:\/\/hinalkg12\.vercel\.app/);
  assert.match(r, /link không chứa mã truy cập/);
  assert.equal(await say('menu'), null); // handed back to core
});

test('entry: no linked username explains linking first', async () => {
  const { handler } = setup({ links: [] });
  assert.match(join(await handler.start(U)), /chưa liên kết username/);
});

test('account info: plan, Gold expiry in VN time, counts, rights', async () => {
  const { say, toMenu } = setup({ backendOpts: { notes: { [NAME]: [{ id: 'n1', text: 'hi' }] } } });
  await toMenu();
  const r = join(await say('1'));
  assert.match(r, /username: hina\.test/);
  assert.match(r, /Gói: trial/);
  assert.match(r, /Hạn Gold đến: 08:00 17\/12\/2026 \(giờ Việt Nam\)/);
  assert.match(r, /Ghi chú riêng: 1\/20/);
  assert.match(r, /Quyền quản lý trong bot:/);
});

test('group toggle: disabled group hidden from menu', async () => {
  const { handler, say } = setup({ config: { personalizationGroups: { notes: false, dns: false } } });
  await handler.start(U);
  const r = join(await say('2'));
  assert.doesNotMatch(r, /Ghi chú/);
  assert.doesNotMatch(r, /DNS/);
  assert.match(r, /Khung Photobooth/);
});

test('notes: add/edit/pin/delete with confirmation and limits', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu();
  let r = join(await say('2'));
  assert.match(r, /Chưa có ghi chú ghim/);
  r = join(await say('1')); // add (0 notes -> 1 = add)
  assert.match(r, /tối đa 46 ký tự/);
  r = join(await say('x'.repeat(47)));
  assert.match(r, /vượt giới hạn 46 ký tự/);
  assert.equal(backend.callsFor('createNote').length, 0);
  r = join(await say('Chào buổi sáng'));
  assert.match(r, /Đã thêm ghi chú "Chào buổi sáng"/);
  r = join(await say('1')); // select note
  assert.match(r, /Sửa nội dung/);
  await say('1'); // edit
  r = join(await say('Chào buổi tối'));
  assert.match(r, /Đã sửa ghi chú thành "Chào buổi tối"/);
  await say('1'); // select
  r = join(await say('2')); // pin this
  assert.match(r, /Đã ghim ghi chú "Chào buổi tối"/);
  await say('1'); // select
  r = join(await say('3')); // delete -> confirm screen, not deleted yet
  assert.match(r, /chắc chắn xóa/);
  assert.equal(backend.callsFor('deleteNote').length, 0);
  r = join(await say('0')); // cancel delete
  assert.match(r, /"Chào buổi tối"/);
  await say('1'); await say('3');
  r = join(await say('1')); // confirm delete
  assert.match(r, /Đã xóa ghi chú/);
  assert.equal(backend.callsFor('deleteNote').length, 1);
});

test('notes: 20-note limit enforced before write; pinned add/remove', async () => {
  const notes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, text: `note ${i}` }));
  const { backend, say, toMenu } = setup({ backendOpts: { notes: { [NAME]: notes }, pinned: { [NAME]: { text: 'ghim cũ' } } } });
  await toMenu();
  let r = join(await say('2'));
  assert.match(r, /20\/20/); assert.match(r, /Ghi chú ghim: "ghim cũ"/);
  r = join(await say('21')); // add
  assert.match(r, /Đã đủ 20 ghi chú/);
  assert.equal(backend.callsFor('createNote').length, 0);
  r = join(await say('23')); // unpin -> confirm
  assert.match(r, /chắc chắn bỏ ghim/);
  r = join(await say('1'));
  assert.match(r, /Đã bỏ ghim/);
});

test('frames: validation rejects non-1080, non-alpha, palette, oversize precisely', () => {
  let v = validateFrameImage(makePng({ w: 720, h: 720 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /720×720.*đúng 1080×1080/);
  v = validateFrameImage(makePng({ colorType: 2 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /chưa có nền trong suốt/);
  v = validateFrameImage(makePng({ colorType: 3, trns: true }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /palette/);
  v = validateFrameImage(makePng({ pad: 7000 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /vượt giới hạn khoảng 8,5 KB/);
  assert.match(v.error, /không tự sửa\/thu nhỏ/);
  v = validateFrameImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /không phải ảnh PNG/);
  assert.equal(inspectPng(makePng()).hasAlpha, true);
  assert.equal(validateFrameImage(makePng(), { name: 'a', shots: 2 }).ok, true);
});

test('frames: upload flow with summary confirm, preview, rename, delete confirm', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu();
  let r = join(await say('3'));
  assert.match(r, /Chưa có khung nào/);
  assert.match(r, /hạn mức khung chưa được xác nhận thống nhất \(tài liệu ghi 16 hoặc 40\)/);
  await say('1'); // add
  await say('Khung hoa');
  r = join(await say('2')); // 2 shots
  assert.match(r, /1080×1080/); assert.match(r, /gửi dạng file/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/f.png', size: 2000 } }));
  assert.match(r, /Kiểm tra trước khi lưu khung/);
  assert.match(r, /PNG 1080×1080, có nền trong suốt/);
  assert.equal(backend.callsFor('uploadFrame').length, 0); // not saved before confirm
  r = join(await say('1')); // confirm
  assert.match(r, /Đã lưu khung "Khung hoa" \(2 ô\)/);
  const payload = backend.callsFor('uploadFrame')[0].payload;
  assert.equal(payload.name, 'Khung hoa'); assert.equal(payload.shots, 2);
  assert.ok(payload.imageBase64.length > 0);
  r = join(await say('1')); // send preview
  assert.match(r, /ảnh xem trước \(icon\)/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/i.png', size: 1000 } }));
  assert.match(r, /Đã lưu ảnh xem trước/);
  r = join(await say('1')); // select frame
  assert.match(r, /Đổi tên khung/);
  await say('1');
  r = join(await say('Khung hoa mới'));
  assert.match(r, /Đã đổi tên khung thành "Khung hoa mới"/);
  await say('1');
  r = join(await say('3')); // delete -> confirm
  assert.match(r, /chắc chắn xóa khung/);
  assert.equal(backend.callsFor('deleteFrame').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã xóa khung/);
});

test('frames: invalid attachment rejected with fix-it message, SSRF guard', async () => {
  const { backend, say, toMenu } = setup({ downloader: async () => makePng({ w: 500, h: 500 }) });
  await toMenu(); await say('3'); await say('1'); await say('Khung x'); await say('1');
  let r = join(await say('', { attachment: { url: 'https://evil.example/f.png' } }));
  assert.match(r, /không đến từ nguồn Zalo được phép/);
  r = join(await say('', { attachment: { url: 'http://files.zalo.example/f.png' } }));
  assert.match(r, /https/);
  r = join(await say('', { attachment: { url: 'https://127.0.0.1/f.png' } }));
  assert.match(r, /không hợp lệ|không đến từ nguồn/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/f.png' } }));
  assert.match(r, /500×500.*đúng 1080×1080/);
  assert.equal(backend.callsFor('uploadFrame').length, 0);
});

test('frames: quota-full and body-too-large backend errors surfaced', async () => {
  const { say, toMenu } = setup({ backendOpts: { frameQuota: 0 } });
  await toMenu(); await say('3'); await say('1'); await say('Khung x'); await say('1');
  await say('', { attachment: { url: 'https://files.zalo.example/f.png' } });
  const r = join(await say('1'));
  assert.match(r, /Đã đủ số khung cho phép/);
  assert.doesNotMatch(r, /Đã lưu khung/);
});

test('widget/reaction/streak: only requested field sent, read-back shown', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { preferences: { [NAME]: { widget_mode: 'auto', reaction_preset: 'default', streak_style: 'flame', love_partner: 'Ai đó' } } },
  });
  await toMenu();
  let r = join(await say('4')); // widget
  assert.match(r, /Chế độ Widget: auto/);
  assert.match(r, /Tên người yêu: Ai đó/);
  await say('2'); // widget_theme
  r = join(await say('6')); // ocean
  assert.match(r, /Đã lưu Màu Widget.*ocean/);
  assert.deepEqual(backend.callsFor('savePreferences')[0].payload.fields, { widget_theme: 'ocean' });
  r = join(await say('5')); // reaction (back at menu)
  assert.match(r, /Preset hiện tại: default/);
  r = join(await say('2')); // love
  assert.match(r, /Đã lưu Reaction.*love/);
  assert.deepEqual(backend.callsFor('savePreferences')[1].payload.fields, { reaction_preset: 'love' });
  r = join(await say('6')); // streak
  assert.match(r, /chỉ là kiểu hiển thị, hệ thống không đọc\/ghi được số ngày streak/);
  r = join(await say('1')); // hourglass_spinning
  assert.match(r, /hourglass_spinning/);
  assert.deepEqual(backend.callsFor('savePreferences')[2].payload.fields, { streak_style: 'hourglass_spinning' });
  // untouched fields preserved
  const prefs = backend.preferences.get(NAME);
  assert.equal(prefs.love_partner, 'Ai đó'); assert.equal(prefs.widget_mode, 'auto');
});

test('widget: date input validation and tet toggle', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu(); await say('4');
  await say('3'); // birthday
  let r = join(await say('31/02/2024'));
  assert.match(r, /không tồn tại trên lịch/);
  r = join(await say('2024-02-14'));
  assert.match(r, /chưa đúng định dạng/);
  r = join(await say('14/02/2000'));
  assert.match(r, /14\/02\/2000/);
  assert.deepEqual(backend.callsFor('savePreferences')[0].payload.fields, { birthday: '2000-02-14' });
  await say('4'); await say('9'); // tet_countdown
  r = join(await say('1'));
  assert.match(r, /Đã lưu Đếm ngược Tết/);
  assert.deepEqual(backend.callsFor('savePreferences')[1].payload.fields, { tet_countdown: true });
});

test('ai: no personal usage numbers, no key in chat, delete with confirm', async () => {
  const { backend, say, toMenu } = setup({ backendOpts: { ai: { [NAME]: { configured: true, shared: true } } } });
  await toMenu();
  let r = join(await say('8'));
  assert.match(r, /Đã gắn khóa/);
  assert.match(r, /không có số liệu riêng cho từng username/);
  assert.doesNotMatch(r, /\d+\s*\/\s*300|lượt còn|lượt đã dùng: \d/);
  assert.match(r, /không gửi khóa AI.*qua chat/);
  r = join(await say('1')); // how to attach on website
  assert.match(r, /website đã đăng nhập: https:\/\/hinalkg12\.vercel\.app/);
  assert.match(r, /AI HD/);
  r = join(await say('2')); // delete -> confirm
  assert.match(r, /chắc chắn xóa khóa AI/);
  assert.equal(backend.callsFor('deleteAiKey').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã xóa khóa AI/);
  assert.match(r, /Chưa gắn khóa/);
});

test('gold date: view/change/reset with validation', async () => {
  const { backend, say, toMenu } = setup({ backendOpts: { goldDate: { [NAME]: '2024-02-14' } } });
  await toMenu();
  let r = join(await say('7'));
  assert.match(r, /Ngày đang hiển thị: 14\/02\/2024/);
  assert.match(r, /không phải hạn gói Gold/);
  await say('1');
  r = join(await say('01/01/1800'));
  assert.match(r, /Năm phải từ 1970 đến 2100/);
  r = join(await say('02/03/2025'));
  assert.match(r, /Hệ thống xác nhận: 02\/03\/2025/);
  assert.equal(backend.callsFor('saveGoldDate')[0].payload.date, '2025-03-02');
  await say('2');
  r = join(await say('1'));
  assert.match(r, /Đã xóa ngày tham gia Gold/);
});

test('dns: view only to owner, rotate warns unverified invalidation', async () => {
  const { backend, say, toMenu, logs } = setup();
  await toMenu();
  let r = join(await say('9'));
  assert.doesNotMatch(r, /mobileconfig/); // not shown before explicit view
  r = join(await say('1'));
  assert.match(r, /HASH_DEMO\.mobileconfig/);
  assert.match(r, /đừng chia sẻ/);
  r = join(await say('2')); // rotate confirm
  assert.match(r, /chưa được xác minh hồ sơ đã cài/);
  assert.equal(backend.callsFor('rotateDns').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã đổi link DNS mới/);
  assert.ok(!logs.join('\n').includes('mobileconfig'), 'DNS URL must never be logged');
});

test('music: settings change with read-back, upload unsupported explained', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { music: { [NAME]: { fx_enabled: false, audio_mode: 'auto', preset: null } } },
  });
  await toMenu();
  let r = join(await say('10'));
  assert.match(r, /chưa nằm trong hợp đồng API đã xác minh/);
  r = join(await say('4')); // upload
  assert.match(r, /chưa hỗ trợ trong bot/);
  assert.match(r, /không hứa tải qua chat sẽ hiển thị/);
  r = join(await say('1')); // toggle fx
  assert.match(r, /Đã lưu hiệu ứng đĩa nhạc/);
  assert.deepEqual(backend.callsFor('saveMusic')[0].payload.fields, { fx_enabled: true });
  await say('2'); // audio mode
  r = join(await say('3')); // preset -> must pick preset
  assert.match(r, /cần chọn một bản nhạc có sẵn/);
  r = join(await say('1')); // lofi
  assert.match(r, /Đã lưu bản nhạc đĩa nhạc/);
  assert.deepEqual(backend.callsFor('saveMusic')[1].payload.fields, { audio_mode: 'preset', preset: 'lofi' });
});

test('bonus apps: view/toggle with confirm and read-back, Tier C noted', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { bonusApps: { [NAME]: { youtube: true, spotify: false } } },
  });
  await toMenu();
  let r = join(await say('11'));
  assert.match(r, /YouTube: Bật/); assert.match(r, /Spotify: Tắt/);
  assert.match(r, /SoundCloud: Chưa có số liệu/);
  assert.match(r, /chưa nằm trong hợp đồng API đã xác minh/);
  r = join(await say('2')); // spotify -> confirm turn on
  assert.match(r, /chắc chắn bật Spotify/);
  r = join(await say('1'));
  assert.match(r, /Đã bật Spotify tặng kèm/);
  assert.equal(backend.bonusApps.get(NAME).spotify, true);
});

test('guide: iPhone steps verbatim, Android missing not invented', async () => {
  const { handler, say } = setup();
  await handler.start(U);
  let r = join(await say('3'));
  assert.match(r, /iPhone\/iPad/); assert.match(r, /Android/);
  r = join(await say('2'));
  assert.match(r, /chưa có hướng dẫn cài Gold cho Android/);
  await say('12'); // guide from menu
  r = join(await say('1'));
  assert.match(r, /Bước 1: Mở link dns_url \(\.mobileconfig\) bằng trình duyệt Safari/);
  assert.match(r, /Bước 5: Vuốt đóng hẳn ứng dụng Locket/);
  r = join(await say('1')); // troubleshooting
  assert.match(r, /Xử lý sự cố/);
  assert.match(r, /TẮT VPN/);
});

test('unsupported list explained, never faked', async () => {
  const { say, toMenu } = setup();
  await toMenu();
  const r = join(await say('13'));
  assert.match(r, /chưa hỗ trợ trong bot/);
  assert.match(r, /Số ngày streak/);
  assert.match(r, /Lượt dùng AI riêng/);
  assert.match(r, /Android/);
});

test('permission: other customer username blocked on every operation', async () => {
  const { backend, handler, say } = setup({ links: [{ username: 'victim.name' }] });
  await handler.start(U);
  const r = join(await say('2')); // in-bot -> permission check
  assert.match(r, /chưa có quyền quản lý username victim\.name/);
  assert.equal(backend.callsFor('getAccount').length, 0);
  // direct backend guard also blocks
  await assert.rejects(
    backend.listNotes({ zaloUserId: 'zalo-2', username: NAME }),
    (e) => e.code === 'FORBIDDEN');
  await assert.rejects(
    backend.getDns({ zaloUserId: 'zalo-2', username: NAME }),
    (e) => e.code === 'FORBIDDEN');
});

test('expired package: reads allowed, writes blocked with explanation', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { expired: [NAME], notes: { [NAME]: [{ id: 'n1', text: 'cũ' }] } },
  });
  await toMenu();
  let r = join(await say('1')); // account still readable
  assert.match(r, /Thông tin tài khoản/);
  assert.match(r, /gói đã hết hạn, bạn xem được thông tin nhưng chưa thay đổi được/);
  r = join(await say('2')); // notes list readable
  assert.match(r, /"cũ"/);
  await say('2'); // add
  r = join(await say('ghi chú mới'));
  assert.match(r, /đã hết hạn nên mình chưa thay đổi được/);
  assert.equal(backend.callsFor('createNote').length, 0);
});

test('ambiguous write: Cần kiểm tra, never claims saved, no auto-retry', async () => {
  const { backend, say, toMenu } = setup({ backendOpts: { failNext: { createNote: 'AMBIGUOUS' } } });
  await toMenu(); await say('2'); await say('1');
  const r = join(await say('ghi chú mơ hồ'));
  assert.match(r, /Cần kiểm tra/);
  assert.doesNotMatch(r, /Đã thêm ghi chú/);
  assert.equal(backend.callsFor('createNote').length, 1); // exactly one attempt
});

test('save claimed only after backend confirms (failure path)', async () => {
  const { say, toMenu } = setup({ backendOpts: { failNext: { savePreferences: 'UNAVAILABLE' } } });
  await toMenu(); await say('5'); // reaction
  const r = join(await say('2'));
  assert.doesNotMatch(r, /Đã lưu/);
  assert.match(r, /chưa thực hiện được/);
});

test('no secrets in logs across flows', async () => {
  const logs = [];
  const { say, toMenu } = setup({ logs });
  await toMenu();
  await say('9'); await say('1'); // view DNS
  await say('8'); // ai
  const all = logs.join('\n');
  assert.doesNotMatch(all, /mobileconfig|HASH_DEMO|token|secret/i);
});

test('group messages ignored; session expiry blocks stale confirm', async () => {
  let t = 1_000_000;
  const backend = new MockManagementBackend({ owners: { [U]: [NAME] } });
  const handler = new ManagementHandler({
    backend, config: { sessionTtlMs: 1000, managementGuide: DEFAULT_MANAGEMENT_GUIDE },
    linksFor: () => [{ username: NAME }], now: () => t,
  });
  await handler.start(U);
  assert.deepEqual(await handler.handle({ zaloUserId: U, text: '2', isGroup: true }), []);
  t += 2000;
  const r = join(await handler.handle({ zaloUserId: U, text: '2' }));
  assert.match(r, /Phiên thao tác quản lý đã hết hạn/);
});
