// Beginner-proof journeys: a confused first-time customer who types
// words instead of digits, asks for help mid-flow, and installs step
// by step must never hit a dead end or an error tone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('beginner: trang chủ khách mới chỉ 4 lựa chọn, có ví dụ gõ số', async () => {
  const bot = makeBot();
  const home = join(await bot.say('u1', 'xin chào'));
  assert.ok(home.includes('1. Dùng thử miễn phí 24 giờ'));
  assert.ok(home.includes('3. Xem đơn hàng và thông tin của tôi'));
  assert.ok(home.includes('Đã mua rồi'));
  assert.ok(!home.includes('Chỉnh sửa Locket'));
  assert.ok(home.includes('Ví dụ: muốn dùng thử miễn phí thì gõ 1'));
  assert.ok(!home.includes('\n5.'));
});

test('beginner: gõ sai được nhắc nhẹ nhàng kèm ví dụ, không phải lỗi', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const r = join(await bot.say('u1', 'cái gì vậy'));
  assert.ok(r.includes('Chưa sao đâu'));
  assert.ok(r.includes('Ví dụ: gõ 1'));
  assert.ok(r.includes('1. Dùng thử miễn phí 24 giờ')); // choices re-shown
  assert.ok(!/chưa hợp lệ|không hợp lệ/.test(r));
});

test('beginner: "số 1", "một", "đồng ý" đều chọn được; kích hoạt kèm ví dụ', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const ask = join(await bot.say('u1', 'số 1'));
  assert.ok(ask.includes('Tên Locket là tên bạn dùng để đăng nhập Locket'));
  assert.ok(ask.includes('Ví dụ: hina.locket'));
  const bad = join(await bot.say('u1', 'Tên Của Tôi!'));
  assert.ok(bad.includes('mình chưa đọc được'));
  assert.ok(bad.includes('hina.locket'));
  const confirm = join(await bot.say('u1', 'be.locket'));
  assert.ok(confirm.includes('Gõ 1 hoặc gõ đồng ý để kích hoạt'));
  assert.ok(confirm.includes('miễn phí'));
  const done = join(await bot.say('u1', 'đồng ý'));
  assert.ok(done.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.ok(done.includes('NHỚ CÀI KHÓA AI'));
  assert.ok(done.includes('HỒ SƠ CÀI GOLD'));
  assert.ok(done.includes('MÃ TRUY CẬP WEB'));
  assert.ok(done.includes('Website cá nhân hóa'));
});

test('beginner: "không" ở màn xác nhận là quay lại, chưa kích hoạt gì', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  await bot.say('u1', 'một');
  await bot.say('u1', 'be.locket');
  const back = join(await bot.say('u1', 'không'));
  assert.ok(!back.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.equal(bot.backend.createCalls, 0);
  assert.equal(bot.store.all('orders').length, 0);
});

test('beginner: gõ "không hiểu" giữa chừng được giải thích lại + lối gặp người thật', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  await bot.say('u1', '1'); // đang chờ tên Locket
  const help = join(await bot.say('u1', 'không hiểu'));
  assert.ok(help.includes('Đừng lo'));
  assert.ok(help.includes('hina.locket'));
  assert.ok(help.includes('Gõ: hỗ trợ'));
  // Vẫn ở đúng bước cũ: gửi tên là đi tiếp được.
  const confirm = join(await bot.say('u1', 'be.locket'));
  assert.ok(confirm.includes('KIỂM TRA TRƯỚC KHI KÍCH HOẠT'));
  const help2 = join(await bot.say('u1', 'trợ giúp'));
  assert.ok(help2.includes('đồng ý'));
  assert.ok(join(await bot.say('u1', 'ok')).includes('KÍCH HOẠT THÀNH CÔNG'));
});

test('beginner: cài Gold từng bước một, vướng thì có lối hỗ trợ', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'be.locket');
  const step1 = join(await bot.say('u1', '2')); // hướng dẫn cài từng bước
  assert.ok(step1.includes('Bước 1 trong'));
  assert.ok(step1.includes('gõ: tiếp'));
  assert.ok(step1.includes('không làm được'));
  assert.ok(!step1.includes('Bước 5')); // chỉ một bước mỗi tin
  const step2 = join(await bot.say('u1', 'tiếp'));
  assert.ok(step2.includes('Bước 2 trong'));
  const stuck = join(await bot.say('u1', 'không làm được'));
  assert.ok(stuck.includes('Đừng lo'));
  const sent = join(await bot.say('u1', 'mình không thấy nút cho phép'));
  assert.ok(sent.includes('ĐÃ TIẾP NHẬN YÊU CẦU'));
});

test('beginner: trang chủ khách cũ chỉ mua Gold, đơn hàng, khóa AI, hỗ trợ', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'be.locket');
  const home = join(await bot.say('u1', 'menu'));
  assert.ok(home.includes('be.locket'));
  assert.ok(home.includes('1. Mua thêm hoặc gia hạn Gold'));
  assert.ok(home.includes('2. Xem đơn hàng và thông tin của tôi'));
  assert.ok(home.includes('3. Cài khóa AI'));
  assert.ok(home.includes('4. Cần người hỗ trợ'));
  assert.ok(!home.includes('Chỉnh sửa Locket'));
  // Từ khóa cá nhân hóa không còn vào được trong bot.
  const notes = join(await bot.say('u1', 'ghi chú'));
  assert.ok(!notes.includes('Thêm ghi chú'));
  // Từ khóa dns/mã truy cập xem lại vẫn chạy.
  assert.ok(join(await bot.say('u1', 'dns')).includes('HỒ SƠ CÀI GOLD'));
});

test('beginner: đã mua rồi thì được hỏi tên Locket rồi mã truy cập web, có giải thích', async () => {
  const bot = makeBot({ backendOpts: { accessCodes: { 'be.locket': 'CODE-BE' } } });
  await bot.say('u1', 'menu');
  await bot.say('u1', 'ba'); // đơn hàng và thông tin
  const ask = join(await bot.say('u1', '1')); // đã mua rồi, liên kết
  assert.ok(ask.includes('TÔI ĐÃ MUA RỒI'));
  assert.ok(ask.includes('Ví dụ: hina.locket'));
  const code = join(await bot.say('u1', 'be.locket'));
  assert.ok(code.includes('mã truy cập web mà admin đã gửi cho bạn'));
  assert.ok(code.includes('Không gửi mật khẩu'));
  const done = join(await bot.say('u1', 'CODE-BE'));
  assert.ok(done.includes('Đã liên kết'));
});

test('beginner: start khởi động bot, menu quay lại menu chính, giá viết đúng chuẩn', async () => {
  const bot = makeBot();
  const home = join(await bot.say('u1', 'start'));
  assert.ok(home.includes('LOCKET STUDIO'));
  assert.ok(home.includes('Khởi động lại bot: gửi start. Quay lại menu chính: gửi menu'));
  const price = join(await bot.say('u1', 'giá'));
  assert.ok(price.includes('Gói 1 năm: 30.000đ'));
  assert.ok(price.includes('Gói vĩnh viễn: 60.000đ'));
  assert.ok(price.includes('Gửi menu để quay lại menu chính'));
  assert.ok(!price.includes('0. Quay lại'));
  const back = join(await bot.say('u1', 'menu'));
  assert.ok(back.includes('1. Dùng thử miễn phí 24 giờ'));
  // start cũng chạy giữa màn quản lý, không bị coi là nhập sai
  await bot.activate('u1', 'be.locket');
  await bot.say('u1', 'dns');
  const restarted = join(await bot.say('u1', 'start'));
  assert.ok(restarted.includes('LOCKET STUDIO'));
  const unknown = join(await bot.say('u2', 'abcxyz'));
  assert.ok(unknown.includes('Muốn bắt đầu lại, bạn gửi: start'));
});
