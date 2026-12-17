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

test('bảng giá từ config; chọn gói tạo đơn trả phí và gửi cách thanh toán', async () => {
  const bot = makeBot({ config: { payment: {
    bankName: 'MB Bank', accountNumber: '0123456789', accountHolder: 'CHU TAI KHOAN', note: '',
  } } });
  await bot.say('u1', 'menu');
  const price = join(await bot.say('u1', '2'));
  assert.ok(price.includes('30.000đ') && price.includes('60.000đ'));
  const pick = join(await bot.say('u1', '1'));
  assert.ok(pick.includes('MUA GOLD — NHẬP TÊN LOCKET'));
  const confirm = join(await bot.say('u1', 'new.buyer'));
  assert.ok(confirm.includes('KIỂM TRA TRƯỚC KHI ĐẶT HÀNG'));
  assert.ok(confirm.includes('30.000đ'));
  const pay = join(await bot.say('u1', '1'));
  assert.ok(pay.includes('ĐƠN ĐÃ TẠO — THANH TOÁN'));
  assert.ok(pay.includes('Số tài khoản: 0123456789'));
  assert.ok(pay.includes('Nội dung chuyển khoản: LS'));
  assert.ok(pay.includes('tự kiểm tra trong vài phút'));
  assert.equal(bot.store.all('orders').length, 1);
  assert.equal(bot.backend.paidCreateCalls, 1);
  assert.equal(bot.backend.createCalls, 0); // không kích hoạt dùng thử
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

test('mua gói trả phí: username đang chọn đi thẳng xác nhận; chưa quyết định thì liên hệ admin', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'buyer.locket');
  await bot.say('u1', 'menu');
  await bot.say('u1', '4'); // mua thêm hoặc gia hạn
  const confirm = join(await bot.say('u1', '1')); // gói 1 năm, username đang chọn
  assert.ok(confirm.includes('KIỂM TRA TRƯỚC KHI ĐẶT HÀNG'));
  assert.ok(confirm.includes('Tên Locket của bạn: buyer.locket'));
  const pay = join(await bot.say('u1', 'đồng ý'));
  assert.ok(pay.includes('ĐƠN ĐÃ TẠO — THANH TOÁN'));
  // Chưa cấu hình chuyển khoản + chưa có link SePay: hướng dẫn nhắn admin kèm mã đơn
  assert.ok(pay.includes('https://zalo.me/0783993549'));
  assert.equal(bot.store.all('orders').length, 2); // dùng thử + đơn trả phí
  // Khách mới chưa quyết định username: liên hệ admin như trước
  const bot2 = makeBot();
  await bot2.say('u2', 'giá');
  await bot2.say('u2', '2');
  const undecided = join(await bot2.say('u2', 'chưa'));
  assert.ok(undecided.includes('LIÊN HỆ MUA GOLD'));
  assert.ok(undecided.includes('Chào admin, mình muốn mua Locket Gold vĩnh viễn.'));
  assert.equal(bot2.store.all('orders').length, 0);
});
