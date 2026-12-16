import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('menu chính đủ 6 mục, lệnh không dấu hoạt động', async () => {
  const bot = makeBot();
  const menu = join(await bot.say('u1', 'menu'));
  for (const s of ['1. Kích hoạt Locket 24 giờ', '2. Bảng giá / Mua Gold', '3. Quản lý Locket của tôi',
    '4. Đơn hàng của tôi', '5. Hướng dẫn cài Gold', '6. Liên hệ hỗ trợ']) assert.ok(menu.includes(s), s);
  assert.ok(join(await bot.say('u1', 'quay lai')).includes('Kích hoạt'));
  assert.ok(join(await bot.say('u1', 'huy')).includes('Đã hủy'));
  assert.ok(join(await bot.say('u1', 'ho tro')).includes('mô tả vấn đề'));
  assert.ok(join(await bot.say('u1', 'menu')).includes('Kích hoạt'));
  const invalid = join(await bot.say('u1', 'xyz'));
  assert.ok(invalid.includes('chưa hiểu'));
});

test('bảng giá từ config; gói trả phí không tạo đơn, chỉ gửi liên hệ + mẫu tin', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const price = join(await bot.say('u1', '2'));
  assert.ok(price.includes('30.000đ') && price.includes('60.000đ'));
  const year = join(await bot.say('u1', '1'));
  assert.ok(year.includes('https://zalo.me/0783993549'));
  assert.ok(year.includes('Chào admin, mình muốn mua Locket Gold 1 năm cho username {username}.'));
  const life = join(await bot.say('u1', '2'));
  assert.ok(life.includes('Chào admin, mình muốn mua Locket Gold vĩnh viễn cho username {username}.'));
  assert.equal(bot.store.all('orders').length, 0);
  assert.equal(bot.backend.createCalls, 0);
});

test('giá đổi theo config; liên hệ khách độc lập người nhận thông báo', async () => {
  const bot = makeBot({ config: { prices: { year: 35000, lifetime: 70000 }, adminContactUrl: 'https://zalo.me/0900000000' } });
  await bot.say('u1', 'menu');
  const price = join(await bot.say('u1', 'gia bao nhieu'));
  assert.ok(price.includes('35.000đ') && price.includes('70.000đ'));
  const contact = join(await bot.say('u1', '1'));
  assert.ok(contact.includes('https://zalo.me/0900000000'));
  assert.ok(!contact.includes('owner-1'));
  assert.equal(bot.config.notificationRecipientId, 'owner-1');
});

test('từ khóa giá không dấu trả bảng giá + lựa chọn liên hệ', async () => {
  for (const kw of ['giá', 'bao nhiêu', 'mua Gold', 'gói năm', 'vĩnh viễn', 'bang gia']) {
    const bot = makeBot();
    await bot.say('u1', 'menu');
    const r = join(await bot.say('u1', kw));
    assert.ok(r.includes('Bảng giá Locket Gold'), kw);
    assert.ok(r.includes('30.000đ'), kw);
  }
});

test('lệnh duyệt không có tác dụng; tin nhóm/tin của mình bị bỏ qua', async () => {
  const bot = makeBot();
  const r = join(await bot.say('u1', 'duyệt'));
  assert.ok(r.includes('không có tác dụng'));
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
