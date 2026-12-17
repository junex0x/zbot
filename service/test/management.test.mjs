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

function setup({ backendOpts = {}, config = {}, links, downloader, logs = [], now, callbacks = {} } = {}) {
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
      adminContactUrl: 'https://zalo.me/admin-test',
      managementGuide: DEFAULT_MANAGEMENT_GUIDE,
      attachmentHosts: ['files.zalo.example'],
      ...config,
    },
    linksFor: () => links ?? [{ username: NAME }],
    logger: { info: (m, meta) => logs.push(`${m} ${JSON.stringify(meta)}`) },
    downloader: downloader ?? (async () => makePng()),
    now,
    ...callbacks,
  });
  let seq = 0;
  const say = (text, extra = {}) => handler.handle({ eventId: `e${++seq}`, zaloUserId: U, text, ...extra });
  const toMenu = async () => { await handler.start(U); await say('1'); };
  return { backend, handler, say, toMenu, logs };
}

// Menu indices (grouped): 1 guide 2 dns 3 ai | 4 notes 5 frames 6 widget
// 7 reaction 8 streak 9 goldDate 10 music 11 bonus | 12 account 13 access-code 14 unsupported

test('entry: choose username, website/in-bot/guide choice, username always shown', async () => {
  const { handler, say } = setup({ links: [{ username: NAME }, { username: 'other.name' }] });
  let r = join(await handler.start(U));
  assert.match(r, /CHỌN LOCKET MUỐN QUẢN LÝ/); assert.match(r, /hina\.test/); assert.match(r, /other\.name/);
  r = join(await say('1'));
  assert.match(r, /Tên Locket của bạn: hina\.test/);
  assert.match(r, /trên website/); assert.match(r, /Chỉnh sửa Locket của tôi/); assert.match(r, /Cài đặt Gold trên iPhone/);
  r = join(await say('6')); // website
  assert.match(r, /https:\/\/hinalkg12\.vercel\.app/);
  assert.match(r, /CHỈNH SỬA TRÊN WEBSITE|CÁ NHÂN HÓA TRÊN WEBSITE/);
  assert.equal(await say('menu'), null); // handed back to core
});

test('entry: no linked username explains linking first', async () => {
  const { handler } = setup({ links: [] });
  assert.match(join(await handler.start(U)), /chưa liên kết tài khoản Locket/);
});

test('account info: plan, Gold expiry in VN time, counts, rights', async () => {
  const { say, toMenu } = setup({ backendOpts: { notes: { [NAME]: [{ id: 'n1', text: 'hi' }] } } });
  await toMenu();
  const r = join(await say('12'));
  assert.match(r, /Tên Locket của bạn: hina\.test/);
  assert.match(r, /Gói: trial/);
  assert.match(r, /Hết hạn Gold: 08:00 17\/12\/2026 \(giờ Việt Nam\)/);
  assert.match(r, /Ghi chú đang dùng: 1\/20/);
  assert.match(r, /Quyền quản lý hiện tại:/);
});

test('group toggle: disabled group hidden from menu', async () => {
  const { handler, say } = setup({ config: { personalizationGroups: { notes: false, dns: false } } });
  await handler.start(U);
  const r = join(await say('1'));
  assert.doesNotMatch(r, /Ghi chú/);
  assert.doesNotMatch(r, /DNS/);
  assert.match(r, /Khung ảnh Photobooth/);
});

test('notes: add/edit/pin/delete with confirmation and limits', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu();
  let r = join(await say('4'));
  assert.match(r, /Chưa đặt ghi chú ghim/);
  r = join(await say('1')); // add (0 notes -> 1 = add)
  assert.match(r, /Giới hạn: 46 ký tự/);
  r = join(await say('x'.repeat(47)));
  assert.match(r, /vượt giới hạn 46 ký tự/);
  assert.equal(backend.callsFor('createNote').length, 0);
  r = join(await say('Chào buổi sáng'));
  assert.match(r, /Đã thêm ghi chú cho username/);
  r = join(await say('1')); // select note
  assert.match(r, /Sửa nội dung/);
  await say('1'); // edit
  r = join(await say('Chào buổi tối'));
  assert.match(r, /Đã cập nhật nội dung ghi chú/);
  await say('1'); // select
  r = join(await say('2')); // pin this
  assert.match(r, /Đã đặt ghi chú ghim/);
  await say('1'); // select
  r = join(await say('3')); // delete -> confirm screen, not deleted yet
  assert.match(r, /XÓA GHI CHÚ/);
  assert.equal(backend.callsFor('deleteNote').length, 0);
  r = join(await say('0')); // cancel delete
  assert.match(r, /Chào buổi tối/);
  await say('1'); await say('3');
  r = join(await say('1')); // confirm delete
  assert.match(r, /Đã xóa ghi chú/);
  assert.equal(backend.callsFor('deleteNote').length, 1);
});

test('notes: 20-note limit enforced before write; pinned add/remove', async () => {
  const notes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, text: `note ${i}` }));
  const { backend, say, toMenu } = setup({ backendOpts: { notes: { [NAME]: notes }, pinned: { [NAME]: { text: 'ghim cũ' } } } });
  await toMenu();
  let r = join(await say('4'));
  assert.match(r, /20\/20/); assert.match(r, /Ghi chú ghim:\nghim cũ/);
  r = join(await say('21')); // add
  assert.match(r, /Đã dùng đủ 20 ghi chú/);
  assert.equal(backend.callsFor('createNote').length, 0);
  r = join(await say('23')); // unpin -> confirm
  assert.match(r, /BỎ GHIM GHI CHÚ/);
  r = join(await say('1'));
  assert.match(r, /Đã bỏ ghim/);
});

test('frames: validation rejects non-1080, non-alpha, palette, oversize precisely', () => {
  let v = validateFrameImage(makePng({ w: 720, h: 720 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /720 × 720 px\. Khung cần 1080 × 1080 px/);
  v = validateFrameImage(makePng({ colorType: 2 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /chưa có kênh trong suốt phù hợp/);
  v = validateFrameImage(makePng({ colorType: 3, trns: true }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /Kiểu PNG này chưa phù hợp/);
  v = validateFrameImage(makePng({ pad: 7000 }), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /vượt giới hạn dữ liệu tải lên/);
  assert.match(v.error, /Bạn có thể tối ưu tệp hoặc liên hệ hỗ trợ/);
  v = validateFrameImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), { name: 'a', shots: 1 });
  assert.equal(v.ok, false); assert.match(v.error, /Khung ảnh cần tệp PNG hợp lệ/);
  assert.equal(inspectPng(makePng()).hasAlpha, true);
  assert.equal(validateFrameImage(makePng(), { name: 'a', shots: 2 }).ok, true);
});

test('frames: upload flow with summary confirm, preview, rename, delete confirm', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu();
  let r = join(await say('5'));
  assert.match(r, /Bạn chưa thêm khung nào/);
  assert.match(r, /KHUNG ẢNH PHOTOBOOTH/);
  await say('1'); // add
  await say('Khung hoa');
  r = join(await say('2')); // 2 shots
  assert.match(r, /1080 × 1080 px/); assert.match(r, /gửi dưới dạng tệp/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/f.png', size: 2000 } }));
  assert.match(r, /KIỂM TRA KHUNG TRƯỚC KHI LƯU/);
  assert.match(r, /Kích thước: 1080 × 1080 px/);
  assert.equal(backend.callsFor('uploadFrame').length, 0); // not saved before confirm
  r = join(await say('1')); // confirm
  assert.match(r, /ĐÃ LƯU KHUNG/);
  const payload = backend.callsFor('uploadFrame')[0].payload;
  assert.equal(payload.name, 'Khung hoa'); assert.equal(payload.shots, 2);
  assert.ok(payload.imageBase64.length > 0);
  r = join(await say('1')); // send preview
  assert.match(r, /ẢNH XEM TRƯỚC CỦA KHUNG/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/i.png', size: 1000 } }));
  assert.match(r, /Đã lưu ảnh xem trước/);
  r = join(await say('1')); // select frame
  assert.match(r, /Đổi tên khung/);
  await say('1');
  r = join(await say('Khung hoa mới'));
  assert.match(r, /Đã đổi tên khung thành “Khung hoa mới”/);
  await say('1');
  r = join(await say('3')); // delete -> confirm
  assert.match(r, /Bạn muốn xóa khung/);
  assert.equal(backend.callsFor('deleteFrame').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã xóa khung/);
});

test('frames: invalid attachment rejected with fix-it message, SSRF guard', async () => {
  const { backend, say, toMenu } = setup({ downloader: async () => makePng({ w: 500, h: 500 }) });
  await toMenu(); await say('5'); await say('1'); await say('Khung x'); await say('1');
  let r = join(await say('', { attachment: { url: 'https://evil.example/f.png' } }));
  assert.match(r, /chỉ nhận tệp từ nguồn được hỗ trợ/);
  r = join(await say('', { attachment: { url: 'http://files.zalo.example/f.png' } }));
  assert.match(r, /Liên kết tệp chưa được hỗ trợ/);
  r = join(await say('', { attachment: { url: 'https://127.0.0.1/f.png' } }));
  assert.match(r, /Chưa mở được tệp từ liên kết này/);
  r = join(await say('', { attachment: { url: 'https://files.zalo.example/f.png' } }));
  assert.match(r, /500 × 500 px\. Khung cần 1080 × 1080 px/);
  assert.equal(backend.callsFor('uploadFrame').length, 0);
});

test('frames: quota-full and body-too-large backend errors surfaced', async () => {
  const { say, toMenu } = setup({ backendOpts: { frameQuota: 0 } });
  await toMenu(); await say('5'); await say('1'); await say('Khung x'); await say('1');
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
  let r = join(await say('6')); // widget
  assert.match(r, /Chế độ Widget: auto/);
  assert.match(r, /Tên người yêu: Ai đó/);
  await say('2'); // widget_theme
  r = join(await say('6')); // ocean
  assert.match(r, /Mục: Màu Widget\nGiá trị mới: ocean/);
  assert.deepEqual(backend.callsFor('savePreferences')[0].payload.fields, { widget_theme: 'ocean' });
  await say('0'); // widget save returns to widget; back to menu
  r = join(await say('7')); // reaction
  assert.match(r, /Bộ biểu cảm hiện tại: default/);
  r = join(await say('2')); // love
  assert.match(r, /Mục: bộ biểu cảm\nGiá trị mới: love/);
  assert.deepEqual(backend.callsFor('savePreferences')[1].payload.fields, { reaction_preset: 'love' });
  await say('0'); // reaction save returns to reaction; back to menu
  r = join(await say('8')); // streak
  assert.match(r, /chỉ đổi hình hiển thị, không thay đổi số ngày Streak/);
  r = join(await say('1')); // hourglass_spinning
  assert.match(r, /hourglass_spinning/);
  assert.deepEqual(backend.callsFor('savePreferences')[2].payload.fields, { streak_style: 'hourglass_spinning' });
  // untouched fields preserved
  const prefs = backend.preferences.get(NAME);
  assert.equal(prefs.love_partner, 'Ai đó'); assert.equal(prefs.widget_mode, 'auto');
});

test('widget: date input validation and tet toggle', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu(); await say('6');
  await say('3'); // birthday
  let r = join(await say('31/02/2024'));
  assert.match(r, /Ngày bạn nhập không tồn tại/);
  r = join(await say('2024-02-14'));
  assert.match(r, /Nhập ngày theo mẫu ngày\/tháng\/năm/);
  r = join(await say('14/02/2000'));
  assert.match(r, /14\/02\/2000/);
  assert.deepEqual(backend.callsFor('savePreferences')[0].payload.fields, { birthday: '2000-02-14' });
  await say('9'); // still on widget after save, tet_countdown
  r = join(await say('1'));
  assert.match(r, /Mục: Đếm ngược Tết/);
  assert.deepEqual(backend.callsFor('savePreferences')[1].payload.fields, { tet_countdown: true });
});

test('ai: no personal usage numbers, attach/test/delete in chat with masking', async () => {
  const { backend, say, toMenu, logs } = setup({ backendOpts: { ai: { [NAME]: { configured: true, shared: true } } } });
  await toMenu();
  let r = join(await say('3'));
  assert.match(r, /Đã gắn khóa/);
  assert.match(r, /không phải số lượt dùng riêng của username này/);
  assert.doesNotMatch(r, /\d+\s*\/\s*300|lượt còn|lượt đã dùng: \d/);
  assert.match(r, /1\. Gắn hoặc đổi khóa AI trong bot/);
  r = join(await say('2')); // test attached key: verdict only
  assert.match(r, /đang hoạt động tốt/);
  assert.equal(backend.callsFor('testAiKey').length, 1);
  r = join(await say('3')); // how to attach on website
  assert.match(r, /Mở trang quản lý: https:\/\/hinalkg12\.vercel\.app/);
  assert.match(r, /Hướng dẫn cấu hình AI/);
  r = join(await say('4')); // delete -> confirm
  assert.match(r, /XÓA KHÓA AI/);
  assert.equal(backend.callsFor('deleteAiKey').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã xóa khóa AI/);
  assert.match(r, /Chưa gắn khóa/);

  // Attach with account_id + token: warning first, masked confirm, no echo.
  const fakeAccountId = '0123456789abcdef0123456789abcdef';
  const fakeToken = 'FAKE-TOKEN-FOR-TEST-ONLY-0001';
  r = join(await say('1'));
  assert.match(r, /nằm trong lịch sử cuộc trò chuyện Zalo/);
  assert.match(r, /xóa tin nhắn chứa khóa/);
  r = join(await say('1'));
  assert.match(r, /CHỌN CÁCH GỬI/);
  r = join(await say('1'));
  assert.match(r, /ACCOUNT ID/);
  r = join(await say('khong-dung-dinh-dang'));
  assert.match(r, /32 ký tự/);
  assert.equal(backend.callsFor('saveAiKey').length, 0);
  r = join(await say(fakeAccountId));
  assert.match(r, /••••cdef/);
  assert.ok(!r.includes(fakeAccountId));
  r = join(await say('token co khoang trang'));
  assert.match(r, /Token chưa đúng định dạng/);
  assert.equal(backend.callsFor('saveAiKey').length, 0);
  r = join(await say(fakeToken));
  assert.match(r, /XÁC NHẬN GẮN KHÓA AI/);
  assert.match(r, /••••cdef/);
  assert.ok(!r.includes(fakeToken) && !r.includes(fakeAccountId));
  assert.equal(backend.callsFor('saveAiKey').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã gắn khóa AI/);
  assert.match(r, /Đã gắn khóa/);
  assert.ok(!r.includes(fakeToken) && !r.includes(fakeAccountId));
  assert.equal(backend.callsFor('saveAiKey').length, 1);
  assert.deepEqual(backend.callsFor('saveAiKey')[0].payload.form, 'account_id+token');
  assert.ok(!JSON.stringify(backend.calls).includes(fakeToken));
  assert.ok(!logs.join(' ').includes(fakeToken) && !logs.join(' ').includes(fakeAccountId));
});

test('frames: clear all with count, confirm, read-back empty', async () => {
  const frames = [
    { id: 'f1', name: 'Khung A', shots: 1, hasPreview: false },
    { id: 'f2', name: 'Khung B', shots: 2, hasPreview: true },
  ];
  const { backend, say, toMenu } = setup({ backendOpts: { frames: { [NAME]: frames } } });
  await toMenu();
  let r = join(await say('5'));
  assert.match(r, /4\. Xóa tất cả khung/);
  r = join(await say('4'));
  assert.match(r, /XÓA TẤT CẢ KHUNG ẢNH/);
  assert.match(r, /Số khung sẽ xóa: 2/);
  assert.match(r, /không có chức năng khôi phục/);
  assert.equal(backend.callsFor('clearFrames').length, 0);
  r = join(await say('0')); // keep
  assert.match(r, /Khung A/);
  assert.equal(backend.callsFor('clearFrames').length, 0);
  r = join(await say('4'));
  r = join(await say('1'));
  assert.match(r, /Đã xóa tất cả khung ảnh/);
  assert.match(r, /Bạn chưa thêm khung nào/);
  assert.equal(backend.callsFor('clearFrames').length, 1);
});

test('gold date: view/change/reset with validation', async () => {
  const { backend, say, toMenu } = setup({ backendOpts: { goldDate: { [NAME]: '2024-02-14' } } });
  await toMenu();
  let r = join(await say('9'));
  assert.match(r, /Ngày đang hiển thị: 14\/02\/2024/);
  assert.match(r, /không làm thay đổi thời hạn gói Gold/);
  await say('1');
  r = join(await say('01/01/1800'));
  assert.match(r, /Năm cần nằm trong khoảng 1970–2100/);
  r = join(await say('02/03/2025'));
  assert.match(r, /thành 02\/03\/2025/);
  assert.equal(backend.callsFor('saveGoldDate')[0].payload.date, '2025-03-02');
  await say('2');
  r = join(await say('1'));
  assert.match(r, /Đã xóa ngày tham gia Gold/);
});

test('dns: view only to owner, rotate warns unverified invalidation', async () => {
  const { backend, say, toMenu, logs } = setup();
  await toMenu();
  let r = join(await say('2'));
  assert.doesNotMatch(r, /mobileconfig/); // not shown before explicit view
  r = join(await say('1'));
  assert.match(r, /HASH_DEMO\.mobileconfig/);
  assert.match(r, /Giữ riêng liên kết này/);
  r = join(await say('2')); // rotate confirm
  assert.match(r, /Chưa xác định được tác động đến hồ sơ cũ/);
  assert.equal(backend.callsFor('rotateDns').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã tạo link cài đặt mới/);
  assert.ok(!logs.join('\n').includes('mobileconfig'), 'DNS URL must never be logged');
});

test('music: settings change with read-back, upload disc/audio in chat', async () => {
  const { backend, handler, say, toMenu } = setup({
    backendOpts: { music: { [NAME]: { fx_enabled: false, audio_mode: 'auto', preset: null } } },
  });
  await toMenu();
  let r = join(await say('10'));
  assert.match(r, /ĐĨA NHẠC/);
  r = join(await say('4')); // upload disc image in chat
  assert.match(r, /TẢI ẢNH ĐĨA NHẠC/);
  assert.match(r, /chưa được xác minh đầy đủ/);
  await say('hủy'); await handler.start(U); await say('1'); await say('10'); // cancel home, back to music
  r = join(await say('1')); // toggle fx
  assert.match(r, /Đã cập nhật hiệu ứng đĩa nhạc/);
  assert.deepEqual(backend.callsFor('saveMusic')[0].payload.fields, { fx_enabled: true });
  await say('2'); // audio mode
  r = join(await say('3')); // preset -> must pick preset
  assert.match(r, /cần một bản nhạc có sẵn/);
  r = join(await say('1')); // lofi
  assert.match(r, /Đã cập nhật bản nhạc đĩa nhạc/);
  assert.deepEqual(backend.callsFor('saveMusic')[1].payload.fields, { audio_mode: 'preset', preset: 'lofi' });
});

test('bonus apps: view/toggle applies immediately (reversible) with read-back, Tier C noted', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { bonusApps: { [NAME]: { youtube: true, spotify: false } } },
  });
  await toMenu();
  let r = join(await say('11'));
  assert.match(r, /YouTube — Bật/); assert.match(r, /Spotify — Tắt/);
  assert.match(r, /SoundCloud — Chưa có thông tin/);
  assert.match(r, /ỨNG DỤNG ĐI KÈM/);
  r = join(await say('2')); // spotify -> toggles on immediately, no confirm
  assert.match(r, /Đã cập nhật ứng dụng Spotify/); assert.match(r, /Trạng thái: Bật/);
  assert.equal(backend.bonusApps.get(NAME).spotify, true);
});

test('guide: iOS only, iPhone steps verbatim, no Android option', async () => {
  const { handler, say } = setup();
  await handler.start(U);
  let r = join(await say('4'));
  assert.doesNotMatch(r, /2\. Android/);
  assert.match(r, /Bước 1 trong 5 bước/);
  assert.match(r, /Bước 1: Mở link cài đặt được cấp cho tài khoản của bạn bằng Safari/);
  r = join(await say('xem hết'));
  assert.match(r, /Bước 5: Đóng hẳn Locket rồi mở lại/);
  r = join(await say('2')); // troubleshooting
  assert.match(r, /Xử lý sự cố/);
  assert.match(r, /VPN\/DNS\/chứng nhận/);
});

test('unsupported list explained, never faked', async () => {
  const { say, toMenu } = setup();
  await toMenu();
  const r = join(await say('14'));
  assert.match(r, /TÍNH NĂNG KHÁC VÀ HỖ TRỢ/);
  assert.doesNotMatch(r, /khóa AI: thực hiện trên website/);
  assert.doesNotMatch(r, /Reaction tùy chỉnh/);
  assert.match(r, /thu hồi hẳn link DNS/);
  assert.match(r, /Số ngày Streak/);
  assert.match(r, /Lượt dùng AI riêng/);
  assert.match(r, /Android/);
  assert.match(r, /Người đã xem Locket: danh sách người xem không được hệ thống cung cấp qua API/);
});

test('permission: other customer username blocked on every operation', async () => {
  const { backend, handler, say } = setup({ links: [{ username: 'victim.name' }] });
  await handler.start(U);
  const r = join(await say('1')); // in-bot -> permission check
  assert.match(r, /cần xác minh quyền quản lý username victim\.name/);
  assert.doesNotMatch(r, /Gói:|Hết hạn Gold/); // no victim account data shown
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
  let r = join(await say('12')); // account still readable
  assert.match(r, /THÔNG TIN LOCKET/);
  assert.match(r, /Quyền chỉnh sửa hiện đã hết hạn/);
  assert.match(r, /BẠN MUỐN LÀM GÌ TIẾP THEO\?/); // account quick actions
  await say('0'); // back to group menu
  r = join(await say('4')); // notes list readable
  assert.match(r, /cũ/);
  await say('2'); // add
  r = join(await say('ghi chú mới'));
  assert.match(r, /Quyền chỉnh sửa hiện đã hết hạn/);
  assert.equal(backend.callsFor('createNote').length, 0);
});

test('ambiguous write: Cần kiểm tra, never claims saved, no auto-retry', async () => {
  const { backend, say, toMenu } = setup({ backendOpts: { failNext: { createNote: 'AMBIGUOUS' } } });
  await toMenu(); await say('4'); await say('1');
  const r = join(await say('ghi chú mơ hồ'));
  assert.match(r, /Thay đổi đang được kiểm tra/);
  assert.doesNotMatch(r, /Đã thêm ghi chú/);
  assert.equal(backend.callsFor('createNote').length, 1); // exactly one attempt
});

test('save claimed only after backend confirms (failure path)', async () => {
  const { say, toMenu } = setup({ backendOpts: { failNext: { savePreferences: 'UNAVAILABLE' } } });
  await toMenu(); await say('7'); // reaction
  const r = join(await say('2'));
  assert.doesNotMatch(r, /Đã lưu/);
  assert.match(r, /Chưa gửi được thay đổi/);
});

test('no secrets in logs across flows', async () => {
  const logs = [];
  const { say, toMenu } = setup({ logs });
  await toMenu();
  await say('2'); await say('1'); // view DNS
  await say('3'); // ai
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
  assert.match(r, /Phiên thao tác đã hết hạn/);
});

test('notes: theme picker, snow effect, clear all with confirmation', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: {
      notes: { [NAME]: [{ id: 'n1', text: 'một' }, { id: 'n2', text: 'hai' }] },
      pinned: { [NAME]: { text: 'ghim' } },
    },
  });
  await toMenu();
  let r = join(await say('4')); // notes: 1-2 notes, 3 add, 4 pinned-set, 5 unpin, 6 pinned-theme, 7 pinned-snow, 8 notes-snow, 9 clear
  assert.match(r, /Đổi màu nền ghi chú ghim/);
  assert.match(r, /Xóa tất cả ghi chú/);
  r = join(await say('1')); // note item
  assert.match(r, /Đổi màu nền/);
  r = join(await say('4')); // theme picker
  assert.match(r, /Tím Lavender/); assert.match(r, /Ngẫu nhiên/);
  r = join(await say('2')); // rose
  assert.match(r, /Đã đổi màu nền thành Hồng Rose/);
  assert.equal(backend.notes.get(NAME)[0].theme, 'rose');
  assert.equal(backend.callsFor('updateNote')[0].payload.text, 'một'); // text preserved
  // pinned theme
  await say('6');
  r = join(await say('21')); // snow_xmas
  assert.match(r, /Đã đổi màu nền thành Tuyết rơi · Thông Noel/);
  assert.equal(backend.pinned.get(NAME).theme, 'snow_xmas');
  // pinned snow on
  await say('7');
  r = join(await say('1'));
  assert.match(r, /Đã bật hiệu ứng tuyết rơi cho ghi chú ghim/);
  assert.equal(backend.pinned.get(NAME).snow, true);
  // notes snow on
  await say('8');
  r = join(await say('1'));
  assert.match(r, /Đã bật hiệu ứng tuyết rơi cho ghi chú của/);
  assert.ok(backend.notes.get(NAME).every((n) => n.snow === true));
  // clear all: confirm screen first, cancel keeps notes
  r = join(await say('9'));
  assert.match(r, /XÓA TẤT CẢ GHI CHÚ/);
  assert.equal(backend.callsFor('clearNotes').length, 0);
  r = join(await say('0'));
  assert.equal(backend.notes.get(NAME).length, 2);
  await say('9');
  r = join(await say('1'));
  assert.match(r, /Đã xóa tất cả ghi chú/);
  assert.equal(backend.notes.get(NAME).length, 0);
  assert.equal(backend.pinned.get(NAME).text, 'ghim'); // pinned kept
});

test('reaction: custom emoji set validated 4-6, saved with read-back', async () => {
  const { backend, say, toMenu } = setup();
  await toMenu();
  let r = join(await say('7')); // reaction
  assert.match(r, /Tự chọn emoji/);
  r = join(await say('7')); // custom
  assert.match(r, /REACTION TỰ CHỌN EMOJI/);
  r = join(await say('❤️ 😍')); // too few
  assert.match(r, /4–6 emoji/);
  assert.equal(backend.callsFor('savePreferences').length, 0);
  r = join(await say('a b c d')); // not emoji
  assert.match(r, /4–6 emoji/);
  r = join(await say('❤️ 😍 🔥 ✨'));
  assert.match(r, /Giá trị mới: ❤️ 😍 🔥 ✨/);
  assert.deepEqual(backend.callsFor('savePreferences')[0].payload.fields,
    { reaction_preset: '❤️ 😍 🔥 ✨' });
});

test('music upload: disc/audio validated, confirmed, honest wording; reset with confirm', async () => {
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const mp3 = new Uint8Array([...Buffer.from('ID3'), 1, 2, 3]);
  let next = jpg;
  const { backend, handler, say, toMenu } = setup({
    backendOpts: { music: { [NAME]: { fx_enabled: false, audio_mode: 'auto', preset: null } } },
    downloader: async () => next,
  });
  const att = { attachment: { url: 'https://files.zalo.example/disc.jpg', size: jpg.length } };
  await toMenu(); await say('10');
  await say('4'); // upload disc
  let r = join(await say('', att));
  assert.match(r, /KIỂM TRA TỆP TRƯỚC KHI GỬI/);
  assert.match(r, /Định dạng: JPG/);
  assert.equal(backend.callsFor('uploadMusicDisc').length, 0); // not sent before confirm
  r = join(await say('1'));
  assert.match(r, /Hệ thống đã nhận ảnh đĩa nhạc/);
  assert.match(r, /chưa được xác minh đầy đủ/);
  assert.equal(backend.callsFor('uploadMusicDisc').length, 1);
  // wrong format for audio
  next = jpg;
  await say('5');
  r = join(await say('', att));
  assert.match(r, /MP3, M4A, AAC, OGG hoặc WAV/);
  assert.equal(backend.callsFor('uploadMusicAudio').length, 0);
  next = mp3;
  r = join(await say('', att));
  assert.match(r, /Định dạng: MP3/);
  r = join(await say('1'));
  assert.match(r, /Hệ thống đã nhận âm thanh đĩa nhạc/);
  // reset disc with confirmation
  r = join(await say('6'));
  assert.match(r, /XÓA ẢNH ĐĨA NHẠC/);
  assert.equal(backend.callsFor('resetMusicDisc').length, 0);
  r = join(await say('1'));
  assert.match(r, /Đã gỡ ảnh đĩa nhạc/);
});

test('frames: real quota shown when backend provides it, honest wording otherwise', async () => {
  const withQuota = setup({
    backendOpts: {
      frameQuota: 10,
      frames: { [NAME]: [{ id: 'f1', name: 'A', shots: 1, hasPreview: false }] },
    },
  });
  await withQuota.toMenu();
  let r = join(await withQuota.say('5'));
  assert.match(r, /Đang dùng: 1\/40 khung — còn thêm được 39 khung/);
  assert.match(r, /Khung 1 ô ảnh: 1\/10/);
  const noQuota = setup();
  await noQuota.toMenu();
  r = join(await noQuota.say('5'));
  assert.match(r, /Hạn mức khung do hệ thống quy định/);
});

test('overview: multi-username plan/expiry/days-left, activate/link options, switch', async () => {
  const calls = [];
  const { handler, say } = setup({
    now: () => Date.parse('2026-12-16T01:00:00Z'),
    links: [{ username: NAME }, { username: 'other.name' }],
    backendOpts: {
      owners: { [U]: [NAME, 'other.name'] },
      accounts: {
        [NAME]: { plan: 'trial', active: true, expiresAt: '2026-12-17T01:00:00Z' },
        'other.name': { plan: '1 năm', active: true, expiresAt: '2026-12-28T01:00:00Z' },
      },
    },
    callbacks: {
      onActivateAnother: async () => { calls.push('activate'); return ['KÍCH HOẠT USERNAME KHÁC']; },
      onLinkMore: async () => { calls.push('link'); return ['LIÊN KẾT THÊM']; },
    },
  });
  let r = join(await handler.start(U));
  assert.match(r, /1\. hina\.test\n {3}Gói: trial\n {3}Hết hạn Gold: .*17\/12\/2026.*\(còn khoảng 1 ngày\)/);
  assert.match(r, /2\. other\.name\n {3}Gói: 1 năm\n {3}Hết hạn Gold: .*28\/12\/2026.*\(còn khoảng 12 ngày\)/);
  assert.match(r, /3\. Mua\/kích hoạt Gold cho username khác/);
  assert.match(r, /4\. Liên kết thêm Locket/);
  assert.match(r, /0\. Quay lại/);
  r = join(await say('3')); // buy/activate for another username -> core callback
  assert.match(r, /KÍCH HOẠT USERNAME KHÁC/);
  assert.deepEqual(calls, ['activate']);
  await handler.start(U);
  r = join(await say('4')); // link another -> core callback
  assert.match(r, /LIÊN KẾT THÊM/);
  assert.deepEqual(calls, ['activate', 'link']);
  await handler.start(U);
  r = join(await say('2')); // choose other.name: plan line + switch option
  assert.match(r, /Tên Locket của bạn: other\.name\nGói: 1 năm/);
  assert.match(r, /còn khoảng 12 ngày/);
  assert.match(r, /7\. Đổi username/);
  assert.match(r, /8\. Mua\/kích hoạt Gold cho username khác/);
  r = join(await say('7')); // switch -> back to overview
  assert.match(r, /CHỌN LOCKET MUỐN QUẢN LÝ/);
  assert.match(r, /other\.name/);
});

test('overview: one account failing degrades per-account, screen still works', async () => {
  const { handler, say } = setup({
    now: () => Date.parse('2026-12-16T01:00:00Z'),
    links: [{ username: NAME }, { username: 'other.name' }],
    // overview endpoint down + other.name not owned -> only that line degrades
    backendOpts: { failNext: { getOverview: 'UNAVAILABLE' } },
  });
  const r = join(await handler.start(U));
  assert.match(r, /1\. hina\.test\n {3}Gói: trial/);
  assert.match(r, /2\. other\.name\n {3}Chưa tải được thông tin gói lúc này\./);
  assert.match(r, /0\. Quay lại/);
  assert.match(join(await say('1')), /Tên Locket của bạn: hina\.test/);
});

test('choice quick actions: plan line, DNS, AI direct, access code once after confirm', async () => {
  const logs = [];
  const { backend, handler, say } = setup({
    logs,
    now: () => Date.parse('2026-12-16T01:00:00Z'),
    backendOpts: { accessCodes: { [NAME]: 'CODE-ONCE-1' } },
  });
  let r = join(await handler.start(U)); // single username choice screen
  assert.match(r, /Tên Locket của bạn: hina\.test\nGói: trial\nHết hạn Gold: .*\(còn khoảng 1 ngày\)/);
  assert.match(r, /2\. Hồ sơ cài Gold/);
  assert.match(r, /3\. Cài khóa AI/);
  assert.match(r, /5\. Xem lại mã riêng/);
  assert.doesNotMatch(r, /Đổi username/); // only one username linked
  r = join(await say('2')); // DNS install screen (link + guide options)
  assert.match(r, /HỒ SƠ CÀI GOLD/);
  assert.match(r, /3\. Hướng dẫn cài Gold/);
  await say('0'); await say('0'); // group menu -> choice
  r = join(await say('3')); // AI group directly
  assert.match(r, /AI — KHÓA AI CỦA BẠN/);
  await say('0'); await say('0'); // group menu -> choice
  r = join(await say('5')); // access code: fresh confirmation first
  assert.match(r, /XEM LẠI MÃ TRUY CẬP/);
  assert.match(r, /hiện một lần/);
  assert.ok(!r.includes('CODE-ONCE-1'));
  assert.equal(backend.callsFor('getAccessCode').length, 0); // not fetched before confirm
  r = join(await say('9')); // invalid: prompt resent, still no code
  assert.ok(!r.includes('CODE-ONCE-1'));
  assert.equal(backend.callsFor('getAccessCode').length, 0);
  const frames = await say('1'); // confirm -> code once + back to choice
  r = join(frames);
  assert.match(r, /MÃ TRUY CẬP CỦA BẠN/);
  assert.equal(r.split('CODE-ONCE-1').length - 1, 1); // shown exactly once
  assert.match(r, /Giữ riêng mã này, không chia sẻ/);
  assert.match(r, /xóa tin nhắn này/);
  assert.match(frames[1], /LOCKET CỦA BẠN/);
  assert.ok(!frames[1].includes('CODE-ONCE-1')); // session prompt never carries it
  assert.ok(!logs.join('\n').includes('CODE-ONCE-1'));
  assert.equal(backend.callsFor('getAccessCode').length, 1);
  // cancel path shows nothing
  await say('5');
  r = join(await say('0'));
  assert.match(r, /LOCKET CỦA BẠN/);
  assert.ok(!r.includes('CODE-ONCE-1'));
  assert.equal(backend.callsFor('getAccessCode').length, 1);
});

test('access code unavailable: honest text + support path, ownership enforced', async () => {
  const { backend, handler, say } = setup(); // no accessCodes seeded
  await handler.start(U);
  await say('5');
  const r = join(await say('1'));
  assert.match(r, /CHƯA XEM ĐƯỢC MÃ TRUY CẬP/);
  assert.match(r, /chưa cung cấp lại mã truy cập/);
  assert.match(r, /gõ "hỗ trợ"/);
  assert.match(r, /https:\/\/zalo\.me\/admin-test/);
  // deep link for a username this Zalo does not manage: blocked, no fetch
  const blocked = join(await handler.startAt(U, 'victim.name', 'access-code'));
  assert.match(blocked, /CẦN XÁC MINH QUYỀN QUẢN LÝ/);
  assert.equal(backend.callsFor('getAccessCode').length, 1); // only the owner call above
  await assert.rejects(
    backend.getAccessCode({ zaloUserId: 'zalo-2', username: NAME }),
    (e) => e.code === 'FORBIDDEN');
  const overview = await backend.getOverview({ zaloUserId: U });
  assert.deepEqual(overview.accounts.map((a) => a.username), [NAME]);
  assert.equal(overview.accounts[0].plan, 'trial');
});

test('startAt deep links: ai group and access-code confirmation', async () => {
  const { handler, say } = setup({ backendOpts: { accessCodes: { [NAME]: 'CODE-DEEP-1' } } });
  let r = join(await handler.startAt(U, NAME, 'ai'));
  assert.match(r, /AI — KHÓA AI CỦA BẠN/);
  assert.match(r, /Tên Locket của bạn: hina\.test/);
  r = join(await handler.startAt(U, NAME, 'access-code'));
  assert.match(r, /XEM LẠI MÃ TRUY CẬP/);
  assert.ok(!r.includes('CODE-DEEP-1'));
  r = join(await say('1'));
  assert.ok(r.includes('CODE-DEEP-1'));
  assert.deepEqual(handler.sessionInfo(U).step, 'mgmt_choice');
  assert.equal(handler.sessionInfo(U).username, NAME);
});

test('account info: days-left line then quick-action menu, consistent back', async () => {
  const { handler, say, toMenu } = setup({
    now: () => Date.parse('2026-12-16T01:00:00Z'),
    links: [{ username: NAME }, { username: 'other.name' }],
    backendOpts: {
      owners: { [U]: [NAME, 'other.name'] },
      accessCodes: { [NAME]: 'CODE-ACC-1' },
    },
  });
  await handler.start(U);
  await say('1'); // choose hina.test
  await say('1'); // in-bot group menu
  let r = join(await say('12')); // account info
  assert.match(r, /THÔNG TIN LOCKET/);
  assert.match(r, /Thời gian Gold còn lại: còn khoảng 1 ngày/);
  assert.match(r, /BẠN MUỐN LÀM GÌ TIẾP THEO\?/);
  assert.match(r, /1\. Hồ sơ cài Gold/);
  assert.match(r, /2\. Cài khóa AI/);
  assert.match(r, /3\. Xem lại mã riêng/);
  assert.match(r, /4\. Hướng dẫn cài Gold/);
  assert.match(r, /5\. Đổi username/);
  assert.match(r, /0\. Quay lại/);
  r = join(await say('2')); // AI directly from account info
  assert.match(r, /AI — KHÓA AI CỦA BẠN/);
  await say('0'); // group menu
  r = join(await say('12')); // account again
  await say('3'); // access code confirm (returns to account quick menu)
  const frames = await say('1');
  assert.ok(frames[0].includes('CODE-ACC-1'));
  assert.match(frames[1], /BẠN MUỐN LÀM GÌ TIẾP THEO\?/);
  assert.ok(!frames[1].includes('CODE-ACC-1'));
  r = join(await say('0')); // back = group menu, like other feature screens
  assert.match(r, /CHỈNH SỬA LOCKET CỦA TÔI/);
  await say('12'); // account
  r = join(await say('5')); // switch username -> overview
  assert.match(r, /CHỌN LOCKET MUỐN QUẢN LÝ/);
});
