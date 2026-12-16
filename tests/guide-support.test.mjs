import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

const GUIDE = {
  iphone: { title: 'Cài Gold trên iPhone', steps: ['Mở Cài đặt', 'Chọn hồ sơ đã tải'] },
  android: { title: 'Cài Gold trên Android', steps: ['Mở ứng dụng Locket', 'Đăng nhập lại'] },
};

test('hướng dẫn chỉ từ config; thiếu config thì báo cần cấu hình, không bịa bước', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const r = join(await bot.say('u1', '5'));
  assert.ok(r.includes('chưa được cấu hình'));
  assert.ok(!r.includes('Bước 1'));
});

test('hỏi thiết bị khi có cả hai; đã cài xong là ghi nhận của khách; gặp lỗi hỏi bước', async () => {
  const bot = makeBot({ config: { guide: GUIDE } });
  const done = join(await bot.activate('u1', 'quinn.locket'));
  assert.ok(done.includes('Kích hoạt thành công'));
  const ask = join(await bot.say('u1', '1'));
  assert.ok(ask.includes('iPhone') && ask.includes('Android'));
  const guide = join(await bot.say('u1', '1'));
  assert.ok(guide.includes('Bước 1: Mở Cài đặt'));
  const claimed = join(await bot.say('u1', '1'));
  assert.ok(claimed.includes('ghi nhận bạn báo đã cài xong'));
  // Xem lại từ menu + báo lỗi
  await bot.say('u1', '5'); await bot.say('u1', '2');
  const askStep = join(await bot.say('u1', '2'));
  assert.ok(askStep.includes('bước nào'));
  const escalated = join(await bot.say('u1', 'bước 2 không thấy nút'));
  assert.ok(escalated.includes('gửi thông tin lỗi'));
  assert.equal(bot.store.all('supportRequests').length, 1);
});

test('cá nhân hóa website: URL không chứa bí mật; cá nhân hóa trong bot theo nhóm bật/tắt', async () => {
  const bot = makeBot({ config: { guide: GUIDE, personalizationGroups: { streak: false } } });
  await bot.activate('u1', 'rosa.locket');
  const web = join(await bot.say('u1', '2'));
  assert.ok(web.includes('https://hinalkg12.vercel.app'));
  assert.ok(!/[?&](code|token|access)/i.test(web));
  assert.ok(web.includes('mã truy cập'));
  // Trong bot: menu 3 -> quản lý -> cá nhân hóa trong bot (module management)
  await bot.say('u1', 'menu');
  const choice = join(await bot.say('u1', '3'));
  assert.ok(choice.includes('Username đang quản lý: rosa.locket'));
  const groups = join(await bot.say('u1', '2'));
  assert.ok(groups.includes('Ghi chú') && groups.includes('Khung Photobooth'));
  assert.ok(!groups.includes('Streak')); // nhóm tắt trong config thì ẩn
  const notes = join(await bot.say('u1', '2')); // Ghi chú
  assert.ok(notes.includes('Thêm ghi chú'));
  await bot.say('u1', '1'); // thêm ghi chú mới
  const applied = join(await bot.say('u1', 'Chào buổi sáng'));
  assert.ok(applied.includes('Đã thêm ghi chú'));
  // "menu" rơi về menu chính của core
  assert.ok(join(await bot.say('u1', 'menu')).includes('Kích hoạt Locket 24 giờ'));
});

test('hỗ trợ gắn username/đơn và xếp thông báo; admin tiếp quản thì bot im, trả lại thì chạy', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'sam.locket');
  await bot.say('u1', '4'); // hỗ trợ từ màn hình sau kích hoạt? đang ở post_activation -> 4
  const prompt = join(await bot.say('u1', 'menu'));
  assert.ok(prompt.includes('Kích hoạt'));
  await bot.say('u1', '6');
  const sent = join(await bot.say('u1', 'Mình không thấy Gold'));
  assert.ok(sent.includes('yêu cầu hỗ trợ'));
  const req = bot.store.all('supportRequests')[0];
  assert.equal(req.username, 'sam.locket');
  assert.ok(bot.store.all('notifications').some((n) => n.eventType === 'supportRequest'));
  // Takeover qua hàng đợi lệnh admin
  bot.poller.queueClient.enqueueCommand('takeover', { zaloUserId: 'u1' });
  await bot.poller.pollOnce();
  assert.deepEqual(await bot.say('u1', 'menu'), []);
  bot.poller.queueClient.enqueueCommand('return_to_bot', { zaloUserId: 'u1' });
  await bot.poller.pollOnce();
  assert.ok(join(await bot.say('u1', 'menu')).includes('Kích hoạt'));
});
