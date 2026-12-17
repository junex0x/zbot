import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import { makeBot, join } from './helpers.mjs';
import { FileStore } from '../service/store/store.mjs';

test('kích hoạt 24 giờ: xác nhận rõ ràng, thành công kèm hạn thật + lựa chọn tiếp theo', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu');
  const intro = join(await bot.say('u1', '1'));
  assert.ok(intro.includes('không cần chuyển khoản') && intro.includes('DÙNG THỬ GOLD 24 GIỜ'));
  const confirm = join(await bot.say('u1', 'alice.locket'));
  assert.ok(confirm.includes('Tên Locket của bạn: alice.locket') && confirm.includes('Gõ 1 hoặc gõ đồng ý để kích hoạt'));
  assert.equal(bot.backend.createCalls, 0); // chưa xác nhận thì chưa gọi backend
  const done = join(await bot.say('u1', '1'));
  assert.ok(done.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.ok(done.includes('alice.locket') && done.includes('Hết hạn hiện tại:'));
  assert.ok(done.includes('giờ Việt Nam'));
  for (const s of ['LINK CÀI ĐẶT GOLD', 'MÃ TRUY CẬP WEB', 'NHỚ CÀI KHÓA AI', 'Cần người hỗ trợ']) {
    assert.ok(done.toLowerCase().includes(s.toLowerCase()), s);
  }
  const orders = bot.store.all('orders');
  assert.equal(orders.length, 1);
  assert.equal(orders[0].source, 'zalo');
  assert.equal(orders[0].zaloUserId, 'u1');
  assert.equal(orders[0].packageCode, 'trial_24h');
  assert.ok(orders[0].idempotencyKey);
  assert.equal(bot.engine.linksFor('u1')[0].username, 'alice.locket');
});

test('chỉ gói 24 giờ kích hoạt được trong bot; tắt nhận 24 giờ thì chặn', async () => {
  const bot = makeBot({ config: { toggles: { trialIntake: false } } });
  await bot.say('u1', 'menu');
  assert.ok(join(await bot.say('u1', '1')).includes('đang tạm dừng'));
  assert.equal(bot.backend.createCalls, 0);
});

test('lặp tin / trùng sự kiện / xác nhận song song không tạo đơn trùng, không cấp trùng', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu'); await bot.say('u1', '1'); await bot.say('u1', 'bob.locket');
  const ev = { eventId: 'dup-1', zaloUserId: 'u1', text: '1' };
  const [a, b] = await Promise.all([bot.engine.handle(ev), bot.engine.handle({ ...ev, eventId: 'dup-2' })]);
  assert.ok(join(a).includes('KÍCH HOẠT THÀNH CÔNG') || join(b).includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.deepEqual(await bot.engine.handle(ev), []); // trùng eventId
  assert.equal(bot.store.all('orders').length, 1);
  assert.equal(bot.backend.issuanceCount, 1);
});

test('timeout: kiểm tra trạng thái trước, không cấp trùng', async () => {
  const bot = makeBot({ backendOpts: { behavior: 'timeout-complete' } });
  const done = join(await bot.activate('u1', 'carol.locket'));
  assert.ok(done.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.equal(bot.backend.issuanceCount, 1);
  assert.ok(bot.backend.statusCalls >= 1);
});

test('mơ hồ/không rõ kết quả: Cần kiểm tra, không báo thất bại chắc chắn, không cấp lại', async () => {
  for (const behavior of ['ambiguous', 'timeout-unknown', 'review']) {
    const bot = makeBot({ backendOpts: { behavior } });
    const r = join(await bot.activate('u1', 'dave.locket'));
    assert.ok(r.includes('đang được kiểm tra kết quả'), behavior);
    assert.ok(!r.includes('Kích hoạt thành công'), behavior);
    // Gửi lại yêu cầu cho cùng username: đang có đơn chờ nên không tạo mới
    await bot.say('u1', 'menu'); await bot.say('u1', '1');
    const again = join(await bot.say('u1', 'dave.locket'));
    assert.ok(again.includes('đã có một yêu cầu đang xử lý') || again.includes('đang được kiểm tra kết quả'), behavior);
    assert.equal(bot.store.all('orders').length, 1, behavior);
  }
});

test('đang xử lý rồi hoàn tất qua poll; chờ duyệt thủ công không báo thành công', async () => {
  const bot = makeBot({ backendOpts: { behavior: 'processing', pollsToComplete: 2 } });
  assert.ok(join(await bot.activate('u1', 'erin.locket')).includes('KÍCH HOẠT THÀNH CÔNG'));
  const bot2 = makeBot({ backendOpts: { offer: { approval: 'manual' } } });
  const r = join(await bot2.activate('u1', 'frank.locket'));
  assert.ok(r.includes('đang chờ duyệt') && !r.includes('KÍCH HOẠT THÀNH CÔNG'));
  assert.ok(r.includes('Đơn hàng của tôi'));
});

test('restart giữ trạng thái đơn (file store), không cấp trùng sau restart', async () => {
  const dir = mkdtempSync(pathJoin(tmpdir(), 'zalo-bot-'));
  const path = pathJoin(dir, 'state.json');
  const bot1 = makeBot({ store: new FileStore(path), backendOpts: { behavior: 'pending_approval' } });
  await bot1.activate('u1', 'gina.locket');
  assert.equal(bot1.store.all('orders').length, 1);
  // "Restart": store mới đọc từ cùng file, backend mới (đơn backend coi như còn đó qua mock riêng)
  const bot2 = makeBot({ store: new FileStore(path) });
  assert.equal(bot2.store.all('orders').length, 1);
  assert.equal(bot2.store.all('orders')[0].status, 'pending_approval');
  await bot2.say('u1', 'menu');
  const orders = join(await bot2.say('u1', 'đơn hàng'));
  assert.ok(orders.includes('gina.locket') && orders.includes('Chờ duyệt'));
});

test('hủy không hoàn tác đơn đã hoàn tất; phiên hết hạn không xác nhận được', async () => {
  let t = Date.now();
  const bot = makeBot({ now: () => t });
  await bot.activate('u1', 'henry.locket');
  assert.ok(join(await bot.say('u1', 'hủy')).includes('Đã dừng thao tác'));
  assert.equal(bot.store.all('orders')[0].status, 'completed');
  // Phiên xác nhận hết hạn
  const bot2 = makeBot({ now: () => t, config: { sessionTtlMs: 1000 } });
  await bot2.say('u1', 'menu'); await bot2.say('u1', '1'); await bot2.say('u1', 'ivan.locket');
  t += 5000;
  const r = join(await bot2.say('u1', '1'));
  assert.ok(r.includes('hết hạn'));
  assert.equal(bot2.backend.createCalls, 0);
  assert.equal(bot2.store.all('orders').length, 0);
});

test('bước cũ (step token lệch) không xác nhận giao dịch mới', async () => {
  const bot = makeBot();
  await bot.say('u1', 'menu'); await bot.say('u1', '1'); await bot.say('u1', 'judy.locket');
  const token = bot.engine.conv('u1').stepToken;
  const r = join(await bot.say('u1', '1', { stepToken: token - 1 }));
  assert.ok(r.includes('không còn hiệu lực'));
  assert.equal(bot.backend.createCalls, 0);
});

test('đơn hết hạn hiển thị đúng; DNS/mã chỉ gửi khi backend cho phép', async () => {
  const bot = makeBot({ backendOpts: { allowDns: true, dnsUrl: 'https://example.com/dns.mobileconfig', allowAccessCode: true, accessCodeToReturn: 'CODE-123' } });
  const done = join(await bot.activate('u1', 'kate.locket'));
  assert.ok(done.includes('https://example.com/dns.mobileconfig'));
  assert.ok(done.includes('CODE-123'));
  const bot2 = makeBot({ backendOpts: { dnsUrl: 'https://example.com/secret.mobileconfig' } });
  const done2 = join(await bot2.activate('u1', 'kate.locket'));
  assert.ok(!done2.includes('secret.mobileconfig'));
  // Hết hạn: sửa trạng thái đơn rồi xem chi tiết
  const order = bot.store.all('orders')[0];
  bot.engine.orders.update(order, { status: 'expired' });
  await bot.say('u1', 'menu');
  const list = join(await bot.say('u1', 'đơn hàng'));
  assert.ok(list.includes('Đã hết hạn'));
});

test('sau kích hoạt: cài khóa AI và xem lại mã truy cập qua management', async () => {
  const bot = makeBot();
  const done = join(await bot.activate('u1', 'post.locket'));
  assert.ok(done.includes('Gõ 1 để cài khóa AI ngay tại đây'));
  assert.ok(done.includes('3. Xem lại mã truy cập web'));
  const ai = join(await bot.say('u1', '1')); // deep-link nhóm AI
  assert.ok(ai.includes('AI — KHÓA AI CỦA BẠN'));
  assert.ok(ai.includes('Tên Locket của bạn: post.locket'));
  await bot.say('u1', 'menu');

  const bot2 = makeBot();
  await bot2.activate('u1', 'code.locket');
  bot2.managementBackend.accessCodes.set('code.locket', 'CODE-POST-1');
  const confirm = join(await bot2.say('u1', '3')); // xem lại mã: xác nhận trước
  assert.ok(confirm.includes('XEM LẠI MÃ TRUY CẬP'));
  assert.ok(!confirm.includes('CODE-POST-1'));
  assert.equal(bot2.managementBackend.callsFor('getAccessCode').length, 0);
  const shown = join(await bot2.say('u1', '1'));
  assert.ok(shown.includes('CODE-POST-1'));
  assert.ok(shown.includes('xóa tin nhắn này'));
  assert.ok(!bot2.logs.join('\n').includes('CODE-POST-1'));
});
