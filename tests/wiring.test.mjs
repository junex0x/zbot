// Core wiring tests: management routing, admin commands, config sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('trang chủ mục 2 -> management; sự kiện vào mgmt trước; menu rơi về core', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'wiring.locket');
  await bot.say('u1', '0');
  const choice = join(await bot.say('u1', 'menu')) && join(await bot.say('u1', '2'));
  assert.ok(choice.includes('Chỉnh sửa Locket của tôi'));
  const groups = join(await bot.say('u1', '1'));
  for (const label of ['Thông tin chi tiết', 'Khung ảnh Photobooth', 'AI', 'Hồ sơ cài Gold', 'Đĩa nhạc']) {
    assert.ok(groups.includes(label), label);
  }
  const account = join(await bot.say('u1', '12'));
  assert.ok(account.includes('wiring.locket'));
  assert.ok(join(await bot.say('u1', 'menu')).includes('2. Chỉnh sửa Locket của tôi'));
  // Chưa liên kết: mục 3 là luồng liên kết bằng mã riêng của core
  await bot.say('u2', 'menu');
  assert.ok(join(await bot.say('u2', '3')).includes('TÔI ĐÃ MUA RỒI'));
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
  assert.ok(join(await bot.say('u1', 'menu')).includes('Chỉnh sửa Locket của tôi'));
});

test('logout: adapter đăng xuất, trạng thái needs-relogin, phiên quản lý bị xóa', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'logout.locket');
  await bot.say('u1', 'menu'); await bot.say('u1', '2'); // mở phiên quản lý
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
  await bot.say('u1', 'menu'); await bot.say('u1', '3');
  const groups = join(await bot.say('u1', '1'));
  assert.ok(!groups.includes('Khung ảnh Photobooth'));
  assert.ok(!groups.includes('Đĩa nhạc'));
  assert.ok(groups.includes('Ghi chú'));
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

test('đính kèm qua core: khung Photobooth tải bằng downloader được nối', async () => {
  // PNG 1080x1080 RGBA thật tối thiểu (header + IDAT rỗng) — validateFrameImage
  // kiểm tra header/alpha/dung lượng, mock backend nhận base64.
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1080, 0); ihdr.writeUInt32BE(1080, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const png = new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', Buffer.alloc(10)), chunk('IEND', Buffer.alloc(0)),
  ]));
  const downloads = [];
  const bot = makeBot({
    config: { attachmentHosts: ['files.example'] },
    downloader: async ({ url, maxBytes }) => { downloads.push({ url, maxBytes }); return png; },
  });
  await bot.activate('u1', 'frame.locket');
  await bot.say('u1', 'menu'); await bot.say('u1', '2'); await bot.say('u1', '1');
  const frames = join(await bot.say('u1', '5')); // Khung ảnh Photobooth
  assert.ok(frames.includes('Thêm khung mới'));
  await bot.say('u1', '1'); // thêm khung
  await bot.say('u1', 'Khung hoa'); // tên
  await bot.say('u1', '1'); // 1 ô
  const done = join(await bot.say('u1', '', {
    attachment: { url: 'https://files.example/khung.png', fileName: 'khung.png', size: png.length },
  }));
  assert.equal(downloads.length, 1);
  assert.ok(downloads[0].maxBytes > 0);
  assert.ok(done.includes('Khung hoa') || done.includes('khung'), done);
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
  await send('4'); // sang bước bảng giá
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
