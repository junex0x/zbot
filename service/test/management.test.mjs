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
  const toMenu = async () => { await handler.start(U); }; // choice screen
  return { backend, handler, say, toMenu, logs };
}

// Purchase-only bot: choice 1 dns 2 ai 3 guide 4 access-code 5 website.
// Personalization groups are dormant/unreachable (website-only).

test('entry: choose username, website/in-bot/guide choice, username always shown', async () => {
  const { handler, say } = setup({ links: [{ username: NAME }, { username: 'other.name' }] });
  let r = join(await handler.start(U));
  assert.match(r, /CHỌN LOCKET MUỐN QUẢN LÝ/); assert.match(r, /hina\.test/); assert.match(r, /other\.name/);
  r = join(await say('1'));
  assert.match(r, /Tên Locket của bạn: hina\.test/);
  assert.match(r, /Cá nhân hóa Locket trên website/); assert.doesNotMatch(r, /Chỉnh sửa Locket của tôi|Ghi chú|Khung ảnh/); assert.match(r, /Cài đặt Gold trên iPhone/);
  r = join(await say('5')); // website
  assert.match(r, /https:\/\/hinalkg12\.vercel\.app/);
  assert.match(r, /CHỈNH SỬA TRÊN WEBSITE|CÁ NHÂN HÓA TRÊN WEBSITE/);
  assert.equal(await say('menu'), null); // handed back to core
});

test('entry: no linked username explains linking first', async () => {
  const { handler } = setup({ links: [] });
  assert.match(join(await handler.start(U)), /chưa liên kết tài khoản Locket/);
});

test('account info: plan, Gold expiry in VN time, website personalization note', async () => {
  const { say, toMenu } = setup({ backendOpts: { notes: { [NAME]: [{ id: 'n1', text: 'hi' }] } } });
  await toMenu();
  const r = join(await say('thông tin'));
  assert.match(r, /Tên Locket của bạn: hina\.test/);
  assert.match(r, /Gói: trial/);
  assert.match(r, /Hết hạn Gold: 08:00 17\/12\/2026 \(giờ Việt Nam\)/);
  assert.match(r, /Cá nhân hóa Locket.*trên website/);
  assert.doesNotMatch(r, /Ghi chú đang dùng|Quyền quản lý hiện tại/);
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

test('ai: no personal usage numbers, attach/test/delete in chat with masking', async () => {
  const { backend, say, toMenu, logs } = setup({ backendOpts: { ai: { [NAME]: { configured: true, shared: true } } } });
  await toMenu();
  let r = join(await say('2')); // AI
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

test('dns: view only to owner, rotate warns unverified invalidation', async () => {
  const { backend, say, toMenu, logs } = setup();
  await toMenu();
  let r = join(await say('1')); // DNS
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

test('guide: iOS only, iPhone steps verbatim, no Android option', async () => {
  const { handler, say } = setup();
  await handler.start(U);
  let r = join(await say('3')); // guide
  assert.doesNotMatch(r, /2\. Android/);
  assert.match(r, /Bước 1 trong 5 bước/);
  assert.match(r, /Bước 1: Mở link cài đặt được cấp cho tài khoản của bạn bằng Safari/);
  r = join(await say('xem hết'));
  assert.match(r, /Bước 5: Đóng hẳn Locket rồi mở lại/);
  r = join(await say('2')); // troubleshooting
  assert.match(r, /Xử lý sự cố/);
  assert.match(r, /VPN\/DNS\/chứng nhận/);
});

test('permission: other customer username blocked on every operation', async () => {
  const { backend, handler, say } = setup({ links: [{ username: 'victim.name' }] });
  await handler.start(U);
  const r = join(await say('1')); // DNS -> permission check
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

test('expired package: account info still readable with expiry note', async () => {
  const { say, toMenu } = setup({ backendOpts: { expired: [NAME] } });
  await toMenu();
  const r = join(await say('thông tin'));
  assert.match(r, /THÔNG TIN LOCKET/);
  assert.match(r, /Quyền chỉnh sửa hiện đã hết hạn/);
  assert.match(r, /BẠN MUỐN LÀM GÌ TIẾP THEO\?/);
});

test('ambiguous write: Cần kiểm tra, never claims saved, no auto-retry', async () => {
  const { backend, say, toMenu } = setup({
    backendOpts: { ai: { [NAME]: { configured: true } }, failNext: { deleteAiKey: 'AMBIGUOUS' } },
  });
  await toMenu(); await say('2'); // AI
  await say('4'); // delete -> confirm
  const r = join(await say('1'));
  assert.match(r, /Thay đổi đang được kiểm tra/);
  assert.doesNotMatch(r, /Đã xóa khóa AI/);
  assert.equal(backend.callsFor('deleteAiKey').length, 1); // exactly one attempt
});

test('no secrets in logs across flows', async () => {
  const logs = [];
  const { say, toMenu } = setup({ logs });
  await toMenu();
  await say('1'); await say('1'); // view DNS
  await say('ai'); // keyword to AI group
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
  assert.match(r, /6\. Đổi username/);
  assert.match(r, /7\. Mua\/kích hoạt Gold cho username khác/);
  r = join(await say('6')); // switch -> back to overview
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
  assert.match(r, /1\. Hồ sơ cài Gold/);
  assert.match(r, /2\. Cài khóa AI/);
  assert.match(r, /4\. Xem lại mã truy cập web/);
  assert.doesNotMatch(r, /Đổi username/); // only one username linked
  r = join(await say('1')); // DNS install screen (link + guide options)
  assert.match(r, /HỒ SƠ CÀI GOLD/);
  assert.match(r, /3\. Hướng dẫn cài Gold/);
  await say('0'); await say('0'); // group menu -> choice
  r = join(await say('2')); // AI group directly
  assert.match(r, /AI — KHÓA AI CỦA BẠN/);
  await say('0'); await say('0'); // group menu -> choice
  r = join(await say('4')); // access code: fresh confirmation first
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
  await say('4');
  r = join(await say('0'));
  assert.match(r, /LOCKET CỦA BẠN/);
  assert.ok(!r.includes('CODE-ONCE-1'));
  assert.equal(backend.callsFor('getAccessCode').length, 1);
});

test('access code unavailable: honest text + support path, ownership enforced', async () => {
  const { backend, handler, say } = setup(); // no accessCodes seeded
  await handler.start(U);
  await say('4');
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
  let r = join(await say('thông tin')); // account info
  assert.match(r, /THÔNG TIN LOCKET/);
  assert.match(r, /Thời gian Gold còn lại: còn khoảng 1 ngày/);
  assert.match(r, /BẠN MUỐN LÀM GÌ TIẾP THEO\?/);
  assert.match(r, /1\. Hồ sơ cài Gold/);
  assert.match(r, /2\. Cài khóa AI/);
  assert.match(r, /3\. Xem lại mã truy cập web/);
  assert.match(r, /4\. Hướng dẫn cài Gold/);
  assert.match(r, /5\. Đổi username/);
  assert.match(r, /0\. Quay lại/);
  r = join(await say('2')); // AI directly from account info
  assert.match(r, /AI — KHÓA AI CỦA BẠN/);
  await say('0'); // group menu
  r = join(await say('4')); // account again
  await say('3'); // access code confirm (returns to account quick menu)
  const frames = await say('1');
  assert.ok(frames[0].includes('CODE-ACC-1'));
  assert.match(frames[1], /BẠN MUỐN LÀM GÌ TIẾP THEO\?/);
  assert.ok(!frames[1].includes('CODE-ACC-1'));
  r = join(await say('0')); // back = group menu, like other feature screens
  assert.match(r, /LOCKET CỦA BẠN/);
  await say('4'); // account
  r = join(await say('5')); // switch username -> overview
  assert.match(r, /CHỌN LOCKET MUỐN QUẢN LÝ/);
});

test('personalization unreachable: keywords/groups route to website', async () => {
  const { handler, say } = setup();
  for (const group of ['notes', 'frames', 'widget', 'reaction', 'streak', 'goldDate', 'music', 'bonus']) {
    const r = join(await handler.startAt(U, NAME, group));
    assert.match(r, /CÁ NHÂN HÓA TRÊN WEBSITE/, group);
    assert.match(r, /https:\/\/hinalkg12\.vercel\.app/, group);
  }
  await handler.start(U);
  const r = join(await say('ghi chú')); // old keyword no longer jumps anywhere
  assert.doesNotMatch(r, /GHI CHÚ\n|Thêm ghi chú/);
});
