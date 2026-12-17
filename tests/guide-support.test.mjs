import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

const GUIDE = {
  iphone: { title: 'Cài Gold trên iPhone', steps: ['Mở Cài đặt', 'Chọn hồ sơ đã tải'] },
  android: { title: 'Cài Gold trên Android', steps: ['Mở ứng dụng Locket', 'Đăng nhập lại'] },
};

test('hướng dẫn trang chủ dùng bản đã duyệt có sẵn khi admin chưa cấu hình', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const r = join(await bot.say('u1', 'hướng dẫn'));
  assert.ok(r.includes('CÀI GOLD TỪNG BƯỚC'));
  assert.ok(r.includes('Bước 1 trong'));
});

test('chỉ iOS: vào thẳng hướng dẫn iPhone; đã cài xong là ghi nhận của khách; gặp lỗi hỏi bước', async () => {
  const bot = makeBot({ config: { guide: GUIDE } });
  const done = join(await bot.activate('u1', 'quinn.locket'));
  assert.ok(done.includes('KÍCH HOẠT THÀNH CÔNG'));
  const guide = join(await bot.say('u1', '1'));
  assert.ok(!guide.includes('Android'));
  assert.ok(guide.includes('Bước 1 trong 2 bước'));
  assert.ok(guide.includes('Mở Cài đặt'));
  assert.ok(join(await bot.say('u1', 'tiếp')).includes('Chọn hồ sơ đã tải'));
  assert.ok(join(await bot.say('u1', 'tiếp')).includes('BẠN ĐÃ ĐI HẾT CÁC BƯỚC'));
  const claimed = join(await bot.say('u1', '1'));
  assert.ok(claimed.includes('Đã ghi nhận bạn xác nhận cài xong'));
  // Xem lại từ trang chủ + báo lỗi
  await bot.say('u1', '1'); // cài đặt Gold từng bước
  const askStep = join(await bot.say('u1', 'không làm được'));
  assert.ok(askStep.includes('Đừng lo'));
  const escalated = join(await bot.say('u1', 'bước 2 không thấy nút'));
  assert.ok(escalated.includes('ĐÃ TIẾP NHẬN YÊU CẦU'));
  assert.equal(bot.store.all('supportRequests').length, 1);
});

test('cá nhân hóa website: URL không chứa bí mật; cá nhân hóa trong bot theo nhóm bật/tắt', async () => {
  const bot = makeBot({ config: { guide: GUIDE, personalizationGroups: { streak: false } } });
  await bot.activate('u1', 'rosa.locket');
  await bot.say('u1', 'menu');
  await bot.say('u1', '2'); // chỉnh sửa Locket
  const web = join(await bot.say('u1', '6')); // chỉnh sửa trên website
  assert.ok(web.includes('https://hinalkg12.vercel.app'));
  assert.ok(!/[?&](code|token|access)/i.test(web));
  assert.ok(web.includes('mã truy cập'));
  // Trong bot: trang chủ -> chỉnh sửa Locket -> nhóm cá nhân hóa
  const home = join(await bot.say('u1', 'menu'));
  assert.ok(home.includes('rosa.locket'));
  const choice = join(await bot.say('u1', '2'));
  assert.ok(choice.includes('Tên Locket của bạn: rosa.locket'));
  const groups = join(await bot.say('u1', '1'));
  assert.ok(groups.includes('Ghi chú') && groups.includes('Khung ảnh Photobooth'));
  assert.ok(!groups.includes('Streak')); // nhóm tắt trong config thì ẩn
  const notes = join(await bot.say('u1', '4')); // Ghi chú
  assert.ok(notes.includes('Thêm ghi chú'));
  await bot.say('u1', '1'); // thêm ghi chú mới
  const applied = join(await bot.say('u1', 'Chào buổi sáng'));
  assert.ok(applied.includes('Đã thêm ghi chú'));
  // "menu" rơi về menu chính của core
  assert.ok(join(await bot.say('u1', 'menu')).includes('Chỉnh sửa Locket của tôi'));
});

test('hỗ trợ gắn username/đơn và xếp thông báo; admin tiếp quản thì bot im, trả lại thì chạy', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'sam.locket');
  await bot.say('u1', '5'); // hỗ trợ từ màn hình sau kích hoạt
  const prompt = join(await bot.say('u1', 'menu'));
  assert.ok(prompt.includes('Chỉnh sửa Locket của tôi'));
  await bot.say('u1', '6');
  const sent = join(await bot.say('u1', 'Mình không thấy Gold'));
  assert.ok(sent.includes('ĐÃ TIẾP NHẬN YÊU CẦU'));
  const req = bot.store.all('supportRequests')[0];
  assert.equal(req.username, 'sam.locket');
  assert.ok(bot.store.all('notifications').some((n) => n.eventType === 'supportRequest'));
  // Takeover qua hàng đợi lệnh admin
  bot.poller.queueClient.enqueueCommand('takeover', { zaloUserId: 'u1' });
  await bot.poller.pollOnce();
  assert.deepEqual(await bot.say('u1', 'menu'), []);
  bot.poller.queueClient.enqueueCommand('return_to_bot', { zaloUserId: 'u1' });
  await bot.poller.pollOnce();
  assert.ok(join(await bot.say('u1', 'menu')).includes('Chỉnh sửa Locket của tôi'));
});
