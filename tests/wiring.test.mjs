// Core wiring tests: management routing, admin commands, config sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('quản lý qua từ khóa -> management purchase-only; menu rơi về core', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'wiring.locket');
  await bot.say('u1', '0');
  const choice = join(await bot.say('u1', 'quản lý'));
  assert.ok(choice.includes('Hồ sơ cài Gold'));
  assert.ok(!choice.includes('Chỉnh sửa Locket của tôi'));
  assert.ok(!choice.includes('Ghi chú'));
  const account = join(await bot.say('u1', 'thông tin'));
  assert.ok(account.includes('wiring.locket'));
  assert.ok(join(await bot.say('u1', 'menu')).includes('1. Mua thêm hoặc gia hạn Gold'));
  // Chưa liên kết: mục 3 là đơn hàng/thông tin, chọn 1 là liên kết mã truy cập web
  await bot.say('u2', 'menu');
  await bot.say('u2', '3');
  assert.ok(join(await bot.say('u2', '1')).includes('TÔI ĐÃ MUA RỒI'));
});

test('pause_customer: bot im với khách đó, resume_customer chạy lại; lưu bền trong store', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'pause.locket');
  bot.poller.queueClient.enqueueCommand('pause_customer', { zaloUserId: 'u1', by: 'admin' });
  await bot.poller.pollOnce();
  assert.equal(bot.store.get('pausedCustomers', 'u1').paused, true);
  assert.deepEqual(await bot.say('u1', 'menu'), []);
  assert.deepEqual(await bot.say('u1', '3'), []);
  // Khách khác không ảnh hưởng
  assert.ok(join(await bot.say('u2', 'menu')).includes('Dùng thử miễn phí 24 giờ'));
  bot.poller.queueClient.enqueueCommand('resume_customer', { zaloUserId: 'u1', by: 'admin' });
  await bot.poller.pollOnce();
  assert.equal(bot.store.get('pausedCustomers', 'u1').paused, false);
  assert.ok(join(await bot.say('u1', 'menu')).includes('Mua thêm hoặc gia hạn Gold'));
});

test('logout: adapter đăng xuất, trạng thái needs-relogin, phiên quản lý bị xóa', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'logout.locket');
  await bot.say('u1', 'menu'); await bot.say('u1', 'quản lý'); // mở phiên quản lý
  assert.equal(bot.management.sessions.size, 1);
  bot.poller.queueClient.enqueueCommand('logout', {});
  await bot.poller.pollOnce();
  assert.equal(bot.adapter.loggedOut, true);
  assert.equal(bot.adapter.state, 'needs-relogin');
  assert.equal(bot.status.snapshot().connection, 'needs-relogin');
  assert.equal(bot.management.sessions.size, 0);
  assert.equal(bot.store.get('meta', 'botSession').state, 'needs-relogin');
  // Liên kết/đơn vẫn giữ
  assert.equal(bot.engine.linksFor('u1').length, 1);
});

test('config_sync: nhóm photobooth/ai/music/dns ánh xạ sang management, config dùng chung', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'sync.locket');
  bot.poller.queueClient.enqueueCommand('config_sync', {
    config: {
      personalizationGroups: { photobooth: false, ai: false, music: false, dns: false },
      prices: { year: 30000, lifetime: 60000 },
    },
  });
  await bot.poller.pollOnce();
  assert.equal(bot.config.personalizationGroups.frames, false);
  assert.equal(bot.engine.config, bot.config);
  assert.equal(bot.management.config, bot.config);
  // Nhóm tắt thì không vào được; cá nhân hóa vẫn không có trong bot.
  const dns = join(await bot.say('u1', 'dns'));
  assert.ok(dns.includes('tạm dừng'));
  await bot.say('u1', 'menu');
  const notes = join(await bot.say('u1', 'ghi chú'));
  assert.ok(!notes.includes('Thêm ghi chú'));
});

test('lệnh admin lạ bị bỏ qua an toàn; notification_event báo send-result', async () => {
  const bot = makeBot();
  bot.poller.queueClient.enqueueCommand('totally_unknown', { zaloUserId: 'u1' });
  bot.poller.queueClient.enqueueCommand('notification_event', {
    eventType: 'webOrder', notificationId: 'ntf-1',
    payload: { orderCode: 'LS1', source: 'Web', username: 'x.locket', amount: 20000, status: 'pending' },
  });
  const result = await bot.poller.pollOnce();
  assert.equal(result.ok, true);
  assert.equal(bot.poller.queueClient.sendResults.length, 1);
  assert.equal(bot.poller.queueClient.sendResults[0].notificationId, 'ntf-1');
  assert.equal(bot.poller.queueClient.sendResults[0].ok, true);
  assert.ok(bot.adapter.sent.some((m) => m.zaloUserId === 'owner-1'));
});

test('đính kèm khung qua bot không còn dùng: cá nhân hóa trên website', async () => {
  const downloads = [];
  const bot = makeBot({
    config: { attachmentHosts: ['files.example'] },
    downloader: async ({ url, maxBytes }) => { downloads.push({ url, maxBytes }); return new Uint8Array(); },
  });
  await bot.activate('u1', 'frame.locket');
  await bot.say('u1', 'menu');
  const r = join(await bot.say('u1', 'khung'));
  assert.ok(!r.includes('Thêm khung mới'));
  assert.equal(downloads.length, 0);
});

test('báo cáo hội thoại lên hàng đợi admin: throttle theo bước, không kèm nội dung tin', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'report.locket');
  const queue = bot.poller.queueClient;
  let seq = 0;
  const send = (text, extra = {}) => bot.handleEvent({
    eventId: `rep_${++seq}`, zaloUserId: 'u1', text, displayName: 'Tên Khách', ...extra,
  });
  await send('menu');
  let events = queue.events.filter((e) => e.type === 'conversation');
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload, {
    zaloUserId: 'u1', displayName: 'Tên Khách',
    managedUsername: 'report.locket', step: 'menu',
  });
  assert.ok(!('text' in events[0].payload));
  await send('menu'); // cùng bước/username/tên: throttle, không báo lại
  assert.equal(queue.events.filter((e) => e.type === 'conversation').length, 1);
  await send('1'); // sang bước bảng giá
  events = queue.events.filter((e) => e.type === 'conversation');
  assert.equal(events.length, 2);
  assert.equal(events[1].payload.step, 'price');
  assert.equal(events[1].payload.displayName, 'Tên Khách');
  await send('1'); // chọn gói -> xác nhận đặt hàng với username đang chọn
  events = queue.events.filter((e) => e.type === 'conversation');
  assert.equal(events.length, 3);
  assert.equal(events[2].payload.step, 'paid_confirm');
  // Tin nhóm/tin của mình không báo cáo
  await bot.handleEvent({ eventId: 'rep_g', zaloUserId: 'u1', text: 'menu', isGroup: true, displayName: 'Tên Khách' });
  await bot.handleEvent({ eventId: 'rep_o', zaloUserId: 'u1', text: 'menu', isOwn: true, displayName: 'Tên Khách' });
  assert.equal(queue.events.filter((e) => e.type === 'conversation').length, 3);
  // Đổi tên hiển thị thì báo lại dù cùng bước
  await send('0', { displayName: 'Tên Mới' }); // quay lại bảng giá + tên mới
  events = queue.events.filter((e) => e.type === 'conversation');
  assert.equal(events.length, 4);
  assert.equal(events[3].payload.displayName, 'Tên Mới');
  assert.ok(events.every((e) => !('text' in e.payload)));
});
