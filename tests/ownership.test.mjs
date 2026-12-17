import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';

test('hai khách cách ly: không xem đơn của nhau, không nhận username của nhau', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'alice.locket');
  await bot.say('u2', 'menu');
  assert.ok(join(await bot.say('u2', 'đơn hàng')).includes('Chưa có đơn nào hiển thị'));
  // u2 nhập username của u1: phải xác minh, không tự nhận quyền
  await bot.say('u2', 'menu'); await bot.say('u2', '1');
  const r = join(await bot.say('u2', 'alice.locket'));
  assert.ok(r.includes('CẦN XÁC MINH QUYỀN QUẢN LÝ'));
  assert.equal(bot.engine.linksFor('u2').length, 0);
  assert.equal(bot.store.all('orders').length, 1);
  // u2 quản lý: chưa liên kết gì
  await bot.say('u2', 'menu');
  await bot.say('u2', '3'); // đơn hàng và thông tin
  assert.ok(join(await bot.say('u2', '1')).includes('TÔI ĐÃ MUA RỒI'));
});

test('liên kết bằng mã truy cập: đúng mã mới liên kết, sai mã bị giới hạn, mã không vào log', async () => {
  const bot = makeBot({ backendOpts: { accessCodes: { 'leo.locket': 'SECRET-CODE-9' } } });
  await bot.say('u1', 'menu'); await bot.say('u1', 'đã mua rồi');
  await bot.say('u1', 'leo.locket');
  assert.ok(join(await bot.say('u1', 'sai-ma')).includes('chưa đúng'));
  assert.equal(bot.engine.linksFor('u1').length, 0);
  await bot.say('u1', 'menu'); await bot.say('u1', 'đã mua rồi'); await bot.say('u1', 'leo.locket');
  const ok = join(await bot.say('u1', 'SECRET-CODE-9'));
  assert.ok(ok.includes('Đã liên kết'));
  assert.ok(!bot.logs.join('\n').includes('SECRET-CODE-9'));
  assert.ok(!JSON.stringify(bot.store.state).includes('SECRET-CODE-9'));
});

test('username đã có chủ: nhập username không phải bằng chứng; không ghi đè liên kết', async () => {
  const bot = makeBot({ backendOpts: { ownedUsernames: ['mia.locket'], accessCodes: { 'mia.locket': 'CODE-MIA' } } });
  await bot.activate('u1', 'nina.locket'); // u1 có username riêng
  // u2 cố liên kết mia (đã có trên hệ thống, chưa liên kết Zalo nào): cần mã đúng
  await bot.say('u2', 'menu'); await bot.say('u2', 'đã mua rồi'); await bot.say('u2', 'mia.locket');
  assert.ok(join(await bot.say('u2', 'doan-mo')).includes('chưa đúng'));
  assert.equal(bot.engine.linksFor('u2').length, 0);
  // Sau khi u2 liên kết đúng, u3 không ghi đè được
  await bot.say('u2', 'menu'); await bot.say('u2', 'đã mua rồi'); await bot.say('u2', 'mia.locket');
  await bot.say('u2', 'CODE-MIA');
  assert.equal(bot.engine.linksFor('u2').length, 1);
  await bot.say('u3', 'menu'); await bot.say('u3', 'đã mua rồi');
  const r = join(await bot.say('u3', 'mia.locket'));
  assert.ok(r.includes('Chưa thể liên kết username này'));
  assert.equal(bot.engine.linkOwner('mia.locket').zaloUserId, 'u2');
});

test('nhiều username, hủy liên kết giữ nguyên đơn/quyền lợi, hiện username đang quản lý', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'olaf.locket');
  await bot.say('u1', '0');
  const menu = join(await bot.say('u1', 'menu'));
  assert.ok(menu.includes('olaf.locket (đang chọn)'));
  const detail = join(await bot.say('u1', 'quản lý'));
  assert.ok(detail.includes('Tên Locket của bạn: olaf.locket'));
  assert.ok(!detail.includes('Chỉnh sửa Locket của tôi'));
  assert.ok(detail.includes('1. Hồ sơ cài Gold') && detail.includes('2. Cài khóa AI') && detail.includes('4. Xem lại mã truy cập web'));
  const confirm = join(await bot.say('u1', '8')); // hủy liên kết
  assert.ok(confirm.includes('vẫn được giữ nguyên'));
  const done = join(await bot.say('u1', '1'));
  assert.ok(done.includes('Đã hủy liên kết'));
  assert.equal(bot.engine.linksFor('u1').length, 0);
  assert.equal(bot.store.all('orders').length, 1); // đơn vẫn còn
  assert.equal(bot.store.all('orders')[0].status, 'completed');
});

test('đơn của mình: chi tiết, lịch sử xử lý, kiểm tra trạng thái; không sửa được trạng thái', async () => {
  const bot = makeBot({ backendOpts: { behavior: 'processing', pollsToComplete: 99 } });
  await bot.activate('u1', 'pete.locket');
  await bot.say('u1', 'menu');
  const list = join(await bot.say('u1', 'đơn hàng'));
  assert.ok(list.includes('pete.locket') && list.includes('Đang kích hoạt'));
  const detail = join(await bot.say('u1', '1'));
  assert.ok(detail.includes('Mã đơn:') && detail.includes('Lịch sử xử lý'));
  const checked = join(await bot.say('u1', '1'));
  assert.ok(checked.includes('Đang kích hoạt') || checked.includes('trạng thái'));
  assert.equal(bot.store.all('orders')[0].status, 'processing');
});
