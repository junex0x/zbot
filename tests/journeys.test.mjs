// Full-conversation journey tests for the redesigned smooth flow.
// Each test counts user inputs so step budgets stay honest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

function journey(bot, user) {
  let inputs = 0;
  return {
    get inputs() { return inputs; },
    async say(text, extra) { inputs += 1; return join(await bot.say(user, text, extra)); },
  };
}

function makePng() {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1080, 0); ihdr.writeUInt32BE(1080, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', Buffer.alloc(10)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

test('journey: khách mới dùng thử trong 4 tin, xong có lối tắt cài đặt', async () => {
  const bot = makeBot();
  const j = journey(bot, 'u1');
  const home = await j.say('menu');
  assert.ok(home.includes('1. Dùng thử miễn phí 24 giờ'));
  assert.ok((await j.say('1')).includes('BẠN GỬI TÊN LOCKET'));
  assert.ok((await j.say('new.locket')).includes('KIỂM TRA TRƯỚC KHI KÍCH HOẠT'));
  const done = await j.say('1');
  assert.ok(done.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.ok(done.includes('Hướng dẫn cài Gold từng bước') && done.includes('cài khóa AI'));
  assert.equal(j.inputs, 4);
  // Returning home shows the username as selected.
  const back = await j.say('menu');
  assert.ok(back.includes('new.locket (đang chọn)'));
  assert.ok(back.includes('2. Xem đơn hàng và thông tin của tôi'));
});

test('journey: khách cũ xem lại dns + mã truy cập, cá nhân hóa lên website', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'old.locket');
  bot.managementBackend.accessCodes.set('old.locket', 'CODE-OLD-1');
  const j = journey(bot, 'u1');
  assert.ok((await j.say('dns')).includes('HỒ SƠ CÀI GOLD'));
  const dnsView = await j.say('1');
  assert.ok(dnsView.includes('HỒ SƠ CÀI GOLD') || dnsView.includes('mobileconfig'));
  assert.equal(j.inputs, 2);
  const k = journey(bot, 'u1');
  assert.ok((await k.say('mã truy cập')).includes('XEM LẠI MÃ TRUY CẬP'));
  assert.ok((await k.say('1')).includes('CODE-OLD-1'));
  // Cá nhân hóa không còn trong bot.
  await bot.say('u1', 'menu');
  const notes = join(await bot.say('u1', 'ghi chú'));
  assert.ok(!notes.includes('Thêm ghi chú'));
});

test('journey: mua gói trả phí với username đang chọn trong 3 tin', async () => {
  const bot = makeBot({ backendOpts: { checkoutUrl: 'https://hinalkg12.vercel.app/pay/LS000000000001?t=abc' } });
  await bot.activate('u1', 'buyer.locket');
  const j = journey(bot, 'u1');
  await j.say('giá');
  const confirm = await j.say('1');
  assert.ok(confirm.includes('KIỂM TRA TRƯỚC KHI ĐẶT HÀNG'));
  const pay = await j.say('1');
  assert.ok(pay.includes('ĐƠN ĐÃ TẠO — THANH TOÁN'));
  assert.ok(pay.includes('https://hinalkg12.vercel.app/pay/'));
  assert.equal(j.inputs, 3);
  assert.equal(bot.store.all('orders').length, 2); // trial + paid
});

test('journey: liên kết username thứ hai rồi đổi qua lại', async () => {
  const bot = makeBot({ backendOpts: { accessCodes: { 'second.name': 'CODE-SECOND' } } });
  await bot.activate('u1', 'first.name');
  const j = journey(bot, 'u1');
  await j.say('menu');
  const choice = await j.say('quản lý');
  assert.ok(choice.includes('Liên kết thêm Locket'));
  assert.ok((await j.say('7')).includes('TÔI ĐÃ MUA RỒI'));
  assert.ok((await j.say('second.name')).includes('XÁC MINH QUYỀN QUẢN LÝ'));
  const linked = await j.say('CODE-SECOND');
  assert.ok(linked.includes('Đã liên kết username second.name'));
  assert.equal(bot.engine.linksFor('u1').length, 2);
  const home = await j.say('menu');
  assert.ok(home.includes('first.name') && home.includes('second.name'));
});

test('journey: hỗ trợ một tin duy nhất kèm ngữ cảnh', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'help.locket');
  const j = journey(bot, 'u1');
  const r = await j.say('hỗ trợ mình không thấy Gold sau khi cài');
  assert.ok(r.includes('ĐÃ TIẾP NHẬN YÊU CẦU'));
  assert.equal(j.inputs, 1);
  const req = bot.store.all('supportRequests')[0];
  assert.equal(req.username, 'help.locket');
  assert.ok(req.text.includes('không thấy Gold'));
});

test('journey: nhập sai, quay lại, hủy không bao giờ vào ngõ cụt', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'safe.locket');
  const j = journey(bot, 'u1');
  await j.say('menu');
  const invalid = await j.say('xyz');
  assert.ok(invalid.includes('mình chưa hiểu ý bạn'));
  assert.ok(invalid.includes('1. Mua thêm hoặc gia hạn Gold')); // choices re-shown
  assert.ok((await j.say('dns')).includes('HỒ SƠ CÀI GOLD'));
  const invalid2 = await j.say('99');
  assert.ok(invalid2.includes('mình chưa hiểu ý bạn'));
  assert.ok(invalid2.includes('HỒ SƠ CÀI GOLD')); // current screen re-shown
  assert.ok((await j.say('quay lại')).includes('LOCKET CỦA BẠN')); // back one level
  const cancelled = await j.say('hủy');
  assert.ok(cancelled.includes('Đã dừng thao tác'));
  assert.ok(cancelled.includes('LOCKET STUDIO')); // home, never silent
});

test('journey: trang chủ khách cũ 4 lựa chọn, khóa AI một chạm', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'quick.locket');
  const home = join(await bot.say('u1', 'menu'));
  assert.ok(home.includes('quick.locket'));
  assert.ok(!home.includes('\n5.')); // purchase-only home
  assert.ok(join(await bot.say('u1', '3')).includes('AI — KHÓA AI'));
  await bot.say('u1', 'menu');
  assert.ok(join(await bot.say('u1', '2')).includes('ĐƠN HÀNG VÀ THÔNG TIN'));
  assert.ok(join(await bot.say('u1', '1')).includes('ĐƠN HÀNG CỦA TÔI'));
});

test('journey: từ khóa biến thể, dấu câu, số có dấu chấm', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'kw.locket');
  assert.ok(join(await bot.say('u1', '  Hạn Dùng!  ')).includes('THÔNG TIN LOCKET'));
  assert.ok(join(await bot.say('u1', 'khóa ai')).includes('AI — KHÓA AI'));
  assert.ok(join(await bot.say('u1', 'hồ sơ cài')).includes('HỒ SƠ CÀI GOLD'));
  await bot.say('u1', 'menu');
  assert.ok(join(await bot.say('u1', '1.')).includes('BẢNG GIÁ'));
  assert.ok(join(await bot.say('u1', '0)')).includes('LOCKET STUDIO'));
});

test('journey: tính năng mua Gold tới được trong 1 tin; cá nhân hóa không vào bot', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'full.locket');
  const cases = [
    ['dns', 'HỒ SƠ CÀI GOLD'], ['ai', 'AI — KHÓA AI'],
    ['thông tin', 'THÔNG TIN LOCKET'], ['mã truy cập', 'XEM LẠI MÃ TRUY CẬP'],
    ['hướng dẫn', 'CÀI GOLD TỪNG BƯỚC'], ['đơn hàng', 'ĐƠN'],
    ['giá', 'BẢNG GIÁ LOCKET GOLD'],
  ];
  for (const [kw, expect] of cases) {
    await bot.say('u1', 'menu');
    const r = join(await bot.say('u1', kw));
    assert.ok(r.includes(expect), `${kw} -> ${expect}`);
  }
  for (const kw of ['ghi chú', 'khung', 'widget', 'reaction', 'streak', 'đĩa nhạc', 'ứng dụng', 'ngày gold']) {
    await bot.say('u1', 'menu');
    const r = join(await bot.say('u1', kw));
    assert.ok(!/Thêm ghi chú|Thêm khung|WIDGET|REACTION|STREAK|ĐĨA NHẠC|ỨNG DỤNG ĐI KÈM/.test(r), kw);
  }
});
