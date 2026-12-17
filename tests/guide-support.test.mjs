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
  const guide = join(await bot.say('u1', '2')); // hướng dẫn từng bước
  assert.ok(!guide.includes('Android'));
  assert.ok(guide.includes('Bước 1 trong 2 bước'));
  assert.ok(guide.includes('Mở Cài đặt'));
  assert.ok(join(await bot.say('u1', 'tiếp')).includes('Chọn hồ sơ đã tải'));
  assert.ok(join(await bot.say('u1', 'tiếp')).includes('BẠN ĐÃ ĐI HẾT CÁC BƯỚC'));
  const claimed = join(await bot.say('u1', '1'));
  assert.ok(claimed.includes('Đã ghi nhận bạn xác nhận cài xong'));
  // Xem lại từ trang chủ + báo lỗi
  await bot.say('u1', 'hướng dẫn'); // cài đặt Gold từng bước
  const askStep = join(await bot.say('u1', 'không làm được'));
  assert.ok(askStep.includes('Đừng lo'));
  const escalated = join(await bot.say('u1', 'bước 2 không thấy nút'));
  assert.ok(escalated.includes('ĐÃ TIẾP NHẬN YÊU CẦU'));
  assert.equal(bot.store.all('supportRequests').length, 1);
});

test('cá nhân hóa chỉ trên website: URL không chứa bí mật, bot không chỉnh nữa', async () => {
  const bot = makeBot({ config: { guide: GUIDE } });
  await bot.activate('u1', 'rosa.locket');
  await bot.say('u1', 'menu');
  await bot.say('u1', '2'); // đơn hàng và thông tin
  const web = join(await bot.say('u1', 'quản lý'));
  assert.ok(web.includes('rosa.locket'));
  const site = join(await bot.say('u1', '5')); // cá nhân hóa trên website
  assert.ok(site.includes('https://hinalkg12.vercel.app'));
  assert.ok(!/[?&](code|token|access)/i.test(site));
  assert.ok(site.includes('mã truy cập'));
  assert.ok(!site.includes('chỉnh ngay trong bot'));
  // Từ khóa cá nhân hóa không mở màn chỉnh trong bot nữa.
  await bot.say('u1', 'menu');
  const notes = join(await bot.say('u1', 'ghi chú'));
  assert.ok(!notes.includes('Thêm ghi chú'));
  assert.ok(join(await bot.say('u1', 'menu')).includes('Mua thêm hoặc gia hạn Gold'));
});

test('hỗ trợ gắn username/đơn và xếp thông báo; admin tiếp quản thì bot im, trả lại thì chạy', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'sam.locket');
  await bot.say('u1', '4'); // hỗ trợ từ màn hình sau kích hoạt
  const prompt = join(await bot.say('u1', 'menu'));
  assert.ok(prompt.includes('Mua thêm hoặc gia hạn Gold'));
  await bot.say('u1', '4');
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
  assert.ok(join(await bot.say('u1', 'menu')).includes('Mua thêm hoặc gia hạn Gold'));
});
