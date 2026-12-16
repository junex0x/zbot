import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBot, join } from './helpers.mjs';
import { MockAdapter } from '../service/adapter/adapter.mjs';
import { acceptEvent, signEvent } from '../service/http/intake.mjs';
import { loadConfig } from '../service/config/config.mjs';
import { redact } from '../service/util.mjs';

test('thông báo chủ: xếp hàng, gửi cho đúng người nhận, lỗi gửi không ảnh hưởng đơn', async () => {
  const adapter = new MockAdapter();
  const bot = makeBot({ adapter });
  await bot.activate('u1', 'tara.locket');
  const types = bot.store.all('notifications').map((n) => n.eventType);
  assert.ok(types.includes('zaloOrder') && types.includes('activationSuccess'));
  const sent = await bot.notifications.flush();
  assert.ok(sent >= 2);
  assert.ok(adapter.sent.every((m) => m.zaloUserId === 'owner-1'));
  assert.ok(adapter.sent.some((m) => m.text.includes('tara.locket')));
  // Lỗi gửi: đơn vẫn hoàn tất, thông báo ở lại hàng đợi rồi failed sau giới hạn
  const adapter2 = new MockAdapter(); adapter2.failSend = true;
  const bot2 = makeBot({ adapter: adapter2 });
  await bot2.activate('u1', 'uma.locket');
  for (let i = 0; i < 6; i += 1) {
    await bot2.notifications.flush();
    // Backoff between attempts: fast-forward past nextAttemptAt each round.
    for (const n of bot2.store.all('notifications')) delete n.nextAttemptAt;
  }
  assert.equal(bot2.store.all('orders')[0].status, 'completed');
  assert.ok(bot2.store.all('notifications').every((n) => n.status === 'failed' && n.attempts <= 5));
});

test('tắt loại sự kiện / tắt thông báo thì không xếp hàng', async () => {
  const bot = makeBot({ config: { notificationEvents: { zaloOrder: false } } });
  await bot.activate('u1', 'vera.locket');
  assert.ok(!bot.store.all('notifications').some((n) => n.eventType === 'zaloOrder'));
  const bot2 = makeBot({ config: { toggles: { notifications: false } } });
  await bot2.activate('u1', 'vera.locket');
  assert.equal(bot2.store.all('notifications').length, 0);
});

test('poll lệnh admin: QR chỉ qua kênh admin, không vào log; config sync có kiểm tra', async () => {
  const bot = makeBot();
  bot.poller.queueClient.enqueueCommand('request_qr', {});
  await bot.poller.pollOnce();
  assert.equal(bot.adapter.state, 'waiting-qr');
  assert.ok(bot.poller.queueClient.transientQr.qrPayload);
  assert.ok(bot.poller.queueClient.transientQr.expiresAt);
  assert.ok(!bot.logs.join('\n').includes(bot.poller.queueClient.transientQr.qrPayload));
  bot.poller.queueClient.enqueueCommand('config_sync', { config: { prices: { year: 31000 } } });
  await bot.poller.pollOnce();
  assert.equal(bot.engine.config.prices.year, 31000);
  // Config chứa bí mật/mã bị từ chối, giữ config cũ
  bot.poller.queueClient.enqueueCommand('config_sync', { config: { greeting: 'api_key=abc123' } });
  await bot.poller.pollOnce();
  assert.equal(bot.engine.config.prices.year, 31000);
});

test('offline gap + gửi lại lệnh: không chạy trùng; heartbeat báo trạng thái thật', async () => {
  const bot = makeBot();
  const cmd = bot.poller.queueClient.enqueueCommand('test_send', {});
  bot.poller.queueClient.offline = true;
  const r1 = await bot.poller.pollOnce();
  assert.equal(r1.ok, false);
  assert.equal(bot.status.snapshot().offline, true);
  assert.equal(await bot.poller.heartbeat(), false);
  bot.poller.queueClient.offline = false;
  await bot.poller.pollOnce();
  assert.equal(bot.adapter.sent.filter((m) => m.text.includes('kiểm tra')).length, 1);
  // Server gửi lại cùng lệnh sau khoảng offline: ack nhưng không chạy lại
  bot.poller.queueClient.pending.push(cmd);
  await bot.poller.pollOnce();
  assert.equal(bot.adapter.sent.filter((m) => m.text.includes('kiểm tra')).length, 1);
  assert.equal(await bot.poller.heartbeat(), true);
  const snap = bot.status.snapshot();
  assert.equal(snap.offline, false);
  assert.ok(snap.lastSeenAt && snap.connection);
  assert.ok(bot.poller.queueClient.heartbeats.length >= 1);
});

test('sự kiện website qua hàng đợi thành thông báo; intake HMAC chống replay, không gửi tùy ý', async () => {
  const bot = makeBot();
  bot.poller.queueClient.enqueueCommand('notification_event',
    { eventType: 'webOrder', payload: { orderCode: 'LS123', source: 'Web', username: 'will.locket', amount: 20000, status: 'pending' } });
  await bot.poller.pollOnce();
  assert.ok(bot.store.all('notifications').some((n) => n.eventType === 'webOrder'));

  const secret = 'test-secret';
  const body = JSON.stringify({ type: 'webOrder', payload: { username: 'xena.locket' } });
  const ts = String(Date.now());
  const headers = { 'x-timestamp': ts, 'x-nonce': 'n1', 'x-signature': signEvent(secret, ts, 'n1', body) };
  const enqueue = (t, p) => bot.notifications.enqueue(t, p);
  assert.equal(acceptEvent({ store: bot.store, secret, headers, body, enqueue }).ok, true);
  assert.equal(acceptEvent({ store: bot.store, secret, headers, body, enqueue }).reason, 'replay');
  const badBody = JSON.stringify({ type: 'send_anything', payload: { text: 'hi' } });
  const h2 = { 'x-timestamp': ts, 'x-nonce': 'n2', 'x-signature': signEvent(secret, ts, 'n2', badBody) };
  assert.equal(acceptEvent({ store: bot.store, secret, headers: h2, body: badBody, enqueue }).reason, 'event-not-allowed');
  const h3 = { ...headers, 'x-nonce': 'n3', 'x-signature': 'deadbeef' };
  assert.equal(acceptEvent({ store: bot.store, secret, headers: h3, body, enqueue }).reason, 'bad-signature');
});

test('config validation: giá/URL/nội dung bí mật; redact che bí mật trong log', () => {
  assert.throws(() => loadConfig({ prices: { year: -1 } }));
  assert.throws(() => loadConfig({ adminContactUrl: 'http://zalo.me/x' }));
  assert.throws(() => loadConfig({ greeting: '<script>alert(1)</script>' }));
  assert.throws(() => loadConfig({ guide: { iphone: { title: 'x', steps: [] } } }));
  const safe = JSON.stringify(redact({ accessCode: 'ABC', qrPayload: 'XYZ', nested: { token: 'T' }, ok: 'hello' }));
  assert.ok(!safe.includes('ABC') && !safe.includes('XYZ') && safe.includes('hello'));
});

test('không bí mật trong log/phản hồi khi kích hoạt có mã truy cập', async () => {
  const bot = makeBot({ backendOpts: { allowAccessCode: true, accessCodeToReturn: 'PRIVATE-CODE-7' } });
  const done = join(await bot.activate('u1', 'yuri.locket'));
  assert.ok(done.includes('PRIVATE-CODE-7')); // chỉ gửi riêng cho khách đó
  assert.ok(!bot.logs.join('\n').includes('PRIVATE-CODE-7'));
  const notifText = bot.store.all('notifications').map((n) => bot.notifications.render(n)).join('\n');
  assert.ok(!notifText.includes('PRIVATE-CODE-7'));
});
