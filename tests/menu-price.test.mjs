import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('trang chủ khách mới: 4 lựa chọn dễ hiểu, lệnh không dấu hoạt động', async () => {
  const bot = makeBot();
  const menu = join(await bot.say('u1', 'menu'));
  for (const s of ['1. Dùng thử miễn phí 24 giờ', '2. Mua Locket Gold (xem giá)',
    '3. Tôi đã mua rồi, muốn cài đặt', '4. Cần người hỗ trợ',
    'Ví dụ: muốn dùng thử miễn phí thì gõ 1', 'gõ: trợ giúp']) assert.ok(menu.includes(s), s);
  assert.ok(!menu.includes('5.')); // tối đa 4 lựa chọn cho khách mới
  assert.ok(join(await bot.say('u1', 'quay lai')).includes('Dùng thử miễn phí 24 giờ'));
  assert.ok(join(await bot.say('u1', 'huy')).includes('Đã dừng thao tác'));
  assert.ok(join(await bot.say('u1', 'ho tro')).includes('Bạn cần hỗ trợ vấn đề gì?'));
  assert.ok(join(await bot.say('u1', 'menu')).includes('Dùng thử miễn phí 24 giờ'));
  const invalid = join(await bot.say('u1', 'xyz'));
  assert.ok(invalid.includes('mình chưa hiểu ý bạn'));
});

test('bảng giá từ config; gói trả phí không tạo đơn, chỉ gửi liên hệ + mẫu tin', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const price = join(await bot.say('u1', '2'));
  assert.ok(price.includes('30.000đ') && price.includes('60.000đ'));
  const pick = join(await bot.say('u1', '1'));
  assert.ok(pick.includes('MUA GOLD — NHẬP USERNAME'));
  assert.ok(pick.includes('Chưa quyết định thì gõ: chưa'));
  const year = join(await bot.say('u1', 'chưa')); // chưa quyết định
  assert.ok(year.includes('https://zalo.me/0783993549'));
  assert.ok(year.includes('Chào admin, mình muốn mua Locket Gold 1 năm.'));
  await bot.say('u1', '0'); // quay lại bảng giá
  await bot.say('u1', '2'); // gói vĩnh viễn -> nhập username
  const life = join(await bot.say('u1', 'chưa')); // chưa quyết định
  assert.ok(life.includes('Chào admin, mình muốn mua Locket Gold vĩnh viễn.'));
  assert.equal(bot.store.all('orders').length, 0);
  assert.equal(bot.backend.createCalls, 0);
});

test('giá đổi theo config; liên hệ khách độc lập người nhận thông báo', async () => {
  const bot = makeBot({ config: { prices: { year: 35000, lifetime: 70000 }, adminContactUrl: 'https://zalo.me/0900000000' } });
  await bot.say('u1', 'menu');
  const price = join(await bot.say('u1', 'gia bao nhieu'));
  assert.ok(price.includes('35.000đ') && price.includes('70.000đ'));
  await bot.say('u1', '1'); // chọn gói -> nhập username
  const contact = join(await bot.say('u1', 'chưa')); // chưa quyết định
  assert.ok(contact.includes('https://zalo.me/0900000000'));
  assert.ok(!contact.includes('owner-1'));
  assert.equal(bot.config.notificationRecipientId, 'owner-1');
});

test('từ khóa giá không dấu trả bảng giá + lựa chọn liên hệ', async () => {
  for (const kw of ['giá', 'bao nhiêu', 'mua Gold', 'gói năm', 'vĩnh viễn', 'bang gia']) {
    const bot = makeBot();
    await bot.say('u1', 'menu');
    const r = join(await bot.say('u1', kw));
    assert.ok(r.includes('BẢNG GIÁ LOCKET GOLD'), kw);
    assert.ok(r.includes('30.000đ'), kw);
  }
});

test('lệnh duyệt không có tác dụng; tin nhóm/tin của mình bị bỏ qua', async () => {
  const bot = makeBot();
  const r = join(await bot.say('u1', 'duyệt'));
  assert.ok(r.includes('chưa dùng được ở bước hiện tại'));
  assert.deepEqual(await bot.say('u1', 'menu', { isGroup: true }), []);
  assert.deepEqual(await bot.say('u1', 'menu', { isOwn: true }), []);
  assert.equal(bot.store.all('orders').length, 0);
});

test('chế độ bảo trì và tắt tự trả lời', async () => {
  const bot = makeBot({ config: { toggles: { maintenanceMode: true } } });
  assert.ok(join(await bot.say('u1', 'menu')).includes('bảo trì'));
  const bot2 = makeBot({ config: { toggles: { autoReply: false } } });
  assert.deepEqual(await bot2.say('u1', 'menu'), []);
});

test('mua gói trả phí: chọn username đã liên kết / nhập khác / chưa quyết định cho mẫu tin admin', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'buyer.locket');
  await bot.say('u1', 'menu');
  await bot.say('u1', '4'); // mua thêm hoặc gia hạn
  const linked = join(await bot.say('u1', '1')); // gói 1 năm -> liên hệ ngay với username đang chọn
  assert.ok(linked.includes('Tên Locket của bạn: buyer.locket'));
  assert.ok(linked.includes('Chào admin, mình muốn mua Locket Gold 1 năm cho username buyer.locket.'));
  const pick = join(await bot.say('u1', '1')); // mua cho username khác
  assert.ok(pick.includes('MUA GOLD — CHỌN USERNAME'));
  assert.ok(pick.includes('1. buyer.locket'));
  const input = join(await bot.say('u1', '2')); // nhập username khác
  assert.ok(input.includes('MUA GOLD — NHẬP USERNAME'));
  const bad = join(await bot.say('u1', 'Tên Không Hợp Lệ!'));
  assert.ok(bad.includes('mình chưa đọc được'));
  const typed = join(await bot.say('u1', 'other.name'));
  assert.ok(typed.includes('Chào admin, mình muốn mua Locket Gold 1 năm cho username other.name.'));
  await bot.say('u1', '1'); // mua cho username khác
  const undecided = join(await bot.say('u1', '3')); // chưa quyết định
  assert.ok(undecided.includes('Tên Locket của bạn: Chưa quyết định'));
  assert.ok(undecided.includes('Chào admin, mình muốn mua Locket Gold 1 năm.'));
  assert.ok(!undecided.includes('Gold 1 năm cho username'));
  assert.equal(bot.store.all('orders').length, 1); // chỉ đơn dùng thử, mua không tạo đơn
  assert.equal(bot.backend.createCalls, 1);
});
