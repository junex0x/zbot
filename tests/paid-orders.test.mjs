import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';
import { BackendError } from '../service/business/backend.mjs';

const PAYMENT = {
  payment: {
    bankName: 'MB Bank', accountNumber: '0123456789',
    accountHolder: 'CHU TAI KHOAN', note: '',
  },
};

async function buyYear(bot, user = 'u1', username = 'buyer.name') {
  await bot.say(user, 'giá');
  await bot.say(user, '1'); // gói 1 năm
  await bot.say(user, username);
  return join(await bot.say(user, '1')); // xác nhận đặt hàng
}

test('mua gói 1 năm: tạo đơn, màn thanh toán, báo đã chuyển khoản, chờ xác nhận', async () => {
  const bot = makeBot({ config: PAYMENT });
  const pay = await buyYear(bot);
  assert.ok(pay.includes('30.000đ'));
  assert.ok(pay.includes('Nội dung chuyển khoản: LS'));
  assert.ok(pay.includes('không cần gửi ảnh biên lai'));
  const claimed = join(await bot.say('u1', 'đã chuyển khoản'));
  assert.ok(claimed.includes('ĐÃ GHI NHẬN BẠO CHUYỂN KHOẢN'.replace('BẠO', 'BẠN BÁO')));
  assert.ok(claimed.includes('Đang chờ admin xác nhận'));
  // Chưa kích hoạt khi chưa xác nhận thanh toán
  assert.equal(bot.engine.linksFor('u1').length, 0);
  const orders = join(await bot.say('u1', 'đơn hàng'));
  assert.ok(orders.includes('Đang chờ admin xác nhận'));
  assert.ok(orders.includes('buyer.name'));
});

test('mua gói vĩnh viễn 60.000đ với link thanh toán SePay', async () => {
  const bot = makeBot({
    backendOpts: { checkoutUrl: 'https://hinalkg12.vercel.app/pay/LS000000000001?t=abc' },
  });
  await bot.say('u1', 'giá');
  const confirm = join(await bot.say('u1', '2'));
  assert.ok(confirm.includes('MUA GOLD — NHẬP TÊN LOCKET'));
  await bot.say('u1', 'forever.name');
  const pay = join(await bot.say('u1', 'đồng ý'));
  assert.ok(pay.includes('60.000đ'));
  assert.ok(pay.includes('quét mã QR'));
  assert.ok(pay.includes('https://hinalkg12.vercel.app/pay/'));
});

test('đặt lại cùng gói + username không tạo đơn trùng', async () => {
  const bot = makeBot({ config: PAYMENT });
  const first = await buyYear(bot);
  const code = /LS[0-9A-F]{12}/.exec(first)[0];
  await bot.say('u1', 'menu');
  const second = await buyYear(bot);
  assert.ok(second.includes(code));
  assert.equal(bot.store.all('orders').filter((o) => o.packageCode === 'year').length, 1);
});

test('SePay/admin xác nhận xong: bot báo kích hoạt + hướng dẫn cài', async () => {
  const bot = makeBot({ config: PAYMENT });
  const pay = await buyYear(bot);
  const code = /LS[0-9A-F]{12}/.exec(pay)[0];
  bot.backend.confirmPaidOrder(code);
  const texts = await bot.engine.handleCustomerMessage({
    zaloUserId: 'u1', kind: 'paid_activated', orderCode: code,
    username: 'buyer.name', packageCode: 'year', amount: 30000,
  });
  const text = join(texts);
  assert.ok(text.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.ok(text.includes('Gói: Locket Gold'));
  assert.ok(!text.includes('1 năm')); // purchased package not shown as current
  assert.ok(text.includes('Admin sẽ hoàn tất nâng cấp đúng gói bạn đã mua'));
  assert.ok(text.includes('HỒ SƠ CÀI GOLD'));
  assert.ok(text.includes('MÃ TRUY CẬP WEB'));
  assert.ok(text.includes('NHỚ CÀI KHÓA AI'));
  assert.equal(bot.engine.linksFor('u1').length, 1);
});

test('admin hủy đơn: bot báo lý do, đơn chuyển Đã hủy', async () => {
  const bot = makeBot({ config: PAYMENT });
  const pay = await buyYear(bot);
  const code = /LS[0-9A-F]{12}/.exec(pay)[0];
  const texts = await bot.engine.handleCustomerMessage({
    zaloUserId: 'u1', kind: 'paid_rejected', orderCode: code,
    username: 'buyer.name', packageCode: 'year', amount: 30000,
    reason: 'Chưa nhận được chuyển khoản',
  });
  const text = join(texts);
  assert.ok(text.includes('ĐƠN ĐÃ HỦY'));
  assert.ok(text.includes('Chưa nhận được chuyển khoản'));
  const orders = join(await bot.say('u1', 'đơn hàng'));
  assert.ok(orders.includes('Đã hủy'));
});

test('đơn trả phí chưa sẵn sàng server: quay về liên hệ admin, không bịa thông tin ngân hàng', async () => {
  const bot = makeBot();
  bot.backend.createPaidOrder = async () => {
    throw new BackendError('NOT_INSTALLED', 'chưa sẵn sàng');
  };
  await bot.say('u1', 'giá');
  await bot.say('u1', '1');
  await bot.say('u1', 'buyer.name');
  const r = join(await bot.say('u1', '1'));
  assert.ok(r.includes('Đặt hàng tự động đang được cập nhật'));
  assert.ok(r.includes('LIÊN HỆ MUA GOLD'));
  assert.ok(!r.includes('Số tài khoản'));
  assert.equal(bot.store.all('orders').length, 0);
});

test('username của người khác: không tạo đơn, giải thích plain', async () => {
  const bot = makeBot({ config: PAYMENT, backendOpts: { ownedUsernames: ['taken.name'] } });
  await bot.say('u1', 'giá');
  await bot.say('u1', '1');
  await bot.say('u1', 'taken.name');
  const r = join(await bot.say('u1', '1'));
  assert.ok(r.includes('xác minh bằng mã truy cập web'));
  assert.equal(bot.store.all('orders').length, 0);
});

test('chi tiết đơn chờ thanh toán có nút đã chuyển khoản', async () => {
  const bot = makeBot({ config: PAYMENT });
  await buyYear(bot);
  await bot.say('u1', 'menu');
  const list = join(await bot.say('u1', 'đơn hàng'));
  assert.ok(list.includes('Chờ chuyển khoản'));
  const detail = join(await bot.say('u1', '1'));
  assert.ok(detail.includes('1. Tôi đã chuyển khoản'));
  const claimed = join(await bot.say('u1', '1'));
  assert.ok(claimed.includes('Đang chờ admin xác nhận'));
});
