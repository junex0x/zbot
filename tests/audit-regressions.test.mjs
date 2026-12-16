// Regression tests for the 2026-12-16 audit fixes. Fake fetch / mocks only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotHttpClient, normalizeBotErrorCode } from '../service/http/bot-client.mjs';
import { HttpBackendClient } from '../service/business/backend.mjs';
import { HttpManagementBackend } from '../service/src/management/backend-client.mjs';
import { createBot } from '../service/index.mjs';
import { MemoryStore, FileStore } from '../service/store/store.mjs';
import { MockAdapter, acquireLock, PerUserQueue } from '../service/adapter/adapter.mjs';
import { isPrivateIp, createAttachmentDownloader } from '../service/adapter/downloader.mjs';
import { normalizeZcaMessage, ZcaJsAdapter } from '../service/adapter/zca.mjs';
import { makeBot } from './helpers.mjs';

const TOKEN = 'test-bot-token-not-real';
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => body,
});
function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return handler(url, init); };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test('checkPermission quản lý gọi POST check-permission, không qua management', async () => {
  const fetchImpl = fakeFetch(async (url) => {
    if (url.endsWith('/api/bot/check-permission')) {
      return jsonRes({ ok: true, data: { allowed: true, expired: false } });
    }
    // Customer management allowlist has no checkPermission: UNSUPPORTED.
    return jsonRes({ ok: false, error: { code: 'UNSUPPORTED', message: 'Chưa hỗ trợ' } }, 400);
  });
  const mgmt = new HttpManagementBackend({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  const perm = await mgmt.checkPermission({ zaloUserId: 'u1', username: 'a.b', action: 'view' });
  assert.deepEqual(perm, { allowed: true, expired: false });
  assert.ok(fetchImpl.calls[0].url.endsWith('/api/bot/check-permission'));
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body),
    { zaloUserId: 'u1', username: 'a.b', action: 'view' });
});

test('mã lỗi customer giữ nguyên: UNSUPPORTED/NOT_INSTALLED/RATE_LIMIT/UNAVAILABLE_x', async () => {
  assert.equal(normalizeBotErrorCode('UNSUPPORTED'), 'UNSUPPORTED');
  assert.equal(normalizeBotErrorCode('NOT_INSTALLED'), 'NOT_INSTALLED');
  assert.equal(normalizeBotErrorCode('RATE_LIMIT'), 'RATE_LIMITED');
  assert.equal(normalizeBotErrorCode('UNAVAILABLE_42P01'), 'UNAVAILABLE_42P01');
  assert.equal(normalizeBotErrorCode('PROVIDER_RAW_XYZ'), 'UNAVAILABLE');
  const fetchImpl = fakeFetch(async () => jsonRes(
    { ok: false, error: { code: 'NOT_INSTALLED', message: 'Chưa sẵn sàng' } }, 503));
  const backend = new HttpBackendClient({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  await assert.rejects(backend.getTrialOffer(), (e) => e.code === 'NOT_INSTALLED');
});

test('ghi gặp 5xx envelope -> AMBIGUOUS; 429 -> RATE_LIMITED không mơ hồ', async () => {
  const mgmt500 = new HttpManagementBackend({
    baseUrl: 'https://customer.example', token: TOKEN,
    fetchImpl: async () => jsonRes({ ok: false, error: { code: 'UNAVAILABLE', message: 'x' } }, 503),
  });
  await assert.rejects(mgmt500.createNote({ zaloUserId: 'u', username: 'a.b', text: 'hi' }),
    (e) => e.code === 'AMBIGUOUS');
  const mgmt429 = new HttpManagementBackend({
    baseUrl: 'https://customer.example', token: TOKEN,
    fetchImpl: async () => jsonRes({ ok: false, error: { code: 'RATE_LIMIT', message: 'x' } }, 429),
  });
  await assert.rejects(mgmt429.createNote({ zaloUserId: 'u', username: 'a.b', text: 'hi' }),
    (e) => e.code === 'RATE_LIMITED');
});

test('support-create đúng schema strict của customer', async () => {
  const fetchImpl = fakeFetch(async () => jsonRes({ ok: true, data: { id: 's1' } }));
  const backend = new HttpBackendClient({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  await backend.createSupport({
    zaloUserId: 'u1', username: null, orderId: 'ord_local', localId: 'sup_1',
    orderCode: 'LS0123456789AB', text: 'giúp mình',
  });
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body),
    { zaloUserId: 'u1', message: 'giúp mình', orderCode: 'LS0123456789AB' });
  await backend.createSupport({ zaloUserId: 'u1', username: 'a.b', orderCode: 'ZB000001', text: 'x' });
  assert.deepEqual(JSON.parse(fetchImpl.calls[1].init.body),
    { zaloUserId: 'u1', message: 'x', username: 'a.b' }); // mã đơn local bị bỏ
});

test('token/baseUrl có khoảng trắng và đuôi /api/bot được chuẩn hóa', async () => {
  const fetchImpl = fakeFetch(async () => jsonRes({ ok: true, data: {} }));
  const client = new BotHttpClient({
    baseUrl: ' https://customer.example/api/bot/ ', token: ` ${TOKEN} `, fetchImpl,
  });
  await client.post('trial-offer', {});
  assert.equal(fetchImpl.calls[0].url, 'https://customer.example/api/bot/trial-offer');
  assert.equal(fetchImpl.calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
});

test('config_sync guide null không xóa guide iPhone đã duyệt; restart nạp lại config đã sync', async () => {
  const store = new MemoryStore();
  const bot = makeBot({ store });
  bot.poller.queueClient.enqueueCommand('config_sync', {
    config: { prices: { year: 31000 }, guide: { general: null, iphone: null, android: null } },
  });
  await bot.poller.pollOnce();
  assert.equal(bot.engine.config.prices.year, 31000);
  assert.equal(bot.engine.config.guide.iphone, null, 'guide core vẫn chờ admin cấu hình');
  assert.ok(bot.management.config.managementGuide.iphone?.steps?.length);
  // Restart: new bot over the same store reloads the synced config.
  const bot2 = makeBot({ store });
  assert.equal(bot2.engine.config.prices.year, 31000);
});

test('pollOnce chồng lấn không chạy lệnh hai lần', async () => {
  const bot = makeBot();
  let release;
  const gate = new Promise((r) => { release = r; });
  const origPoll = bot.poller.queueClient.poll.bind(bot.poller.queueClient);
  bot.poller.queueClient.poll = async () => { await gate; return origPoll(); };
  bot.poller.queueClient.enqueueCommand('test_send', {});
  const first = bot.poller.pollOnce();
  const second = await bot.poller.pollOnce();
  assert.equal(second.skipped, true);
  release();
  await first;
  assert.equal(bot.adapter.sent.filter((m) => m.text.includes('kiểm tra')).length, 1);
});

test('thông báo: loại lạ bị bỏ, flush chồng không gửi trùng, có backoff', async () => {
  const bot = makeBot();
  assert.equal(bot.notifications.enqueue('send_anything', {}), null);
  bot.notifications.enqueue('webOrder', { username: 'a.b' });
  const [a, b] = await Promise.all([bot.notifications.flush(), bot.notifications.flush()]);
  assert.equal(a + b, 1);
  assert.equal(bot.adapter.sent.length, 1);
  const bot2 = makeBot({ adapter: Object.assign(new MockAdapter(), { failSend: true }) });
  bot2.notifications.enqueue('webOrder', { username: 'a.b' });
  await bot2.notifications.flush();
  const item = bot2.store.all('notifications')[0];
  assert.ok(item.nextAttemptAt && Date.parse(item.nextAttemptAt) > Date.now() - 1000);
  await bot2.notifications.flush(); // still backing off: no new attempt
  assert.equal(bot2.store.all('notifications')[0].attempts, 1);
});

test('FileStore hỏng: giữ bản corrupt, mode 0600, prune dữ liệu dedupe cũ', () => {
  const dir = mkdtempSync(join(tmpdir(), 'zbot-store-'));
  const path = join(dir, 'state.json');
  writeFileSync(path, '{not json');
  const store = new FileStore(path);
  assert.ok(readdirSync(dir).some((f) => f.includes('.corrupt-')));
  store.put('links', 'u:a.b', { zaloUserId: 'u', username: 'a.b' });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  store.put('processedEvents', 'old', { at: '2020-01-01T00:00:00Z' });
  store.put('processedEvents', 'new', { at: new Date().toISOString() });
  assert.equal(store.pruneOld(Date.now() - 30 * 24 * 3600 * 1000), 1);
  assert.ok(store.get('processedEvents', 'new'));
  assert.ok(store.get('links', 'u:a.b')); // links never pruned
  assert.ok(existsSync(path));
});

test('khóa listener: release không xóa khóa của tiến trình khác; hàng đợi user tự dọn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zbot-lock-'));
  const lock = acquireLock(dir);
  assert.ok(lock);
  assert.equal(acquireLock(dir), null); // same process already holds it
  writeFileSync(lock.path, '999999'); // successor took over
  lock.release();
  assert.ok(existsSync(lock.path));
  const queue = new PerUserQueue();
  await queue.run('u1', async () => 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(queue.chains.size, 0);
});

test('downloader: IPv6 mapped loopback bị chặn', () => {
  assert.equal(isPrivateIp('::ffff:7f00:1'), true);
  assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIp('8.8.8.8'), false);
});

test('normalizeZcaMessage: ts hỏng không crash', () => {
  const ev = normalizeZcaMessage(
    { type: 0, isSelf: false, threadId: 'u1', data: { msgId: 'm1', content: 'hi', ts: 'garbage' } },
    { User: 0, Group: 1 });
  assert.equal(ev.text, 'hi');
  assert.ok(!Number.isNaN(Date.parse(ev.at)));
});

test('QR giao lên kênh admin thất bại -> qrDelivered false để poller gửi lại', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zbot-qr-'));
  const adapter = new ZcaJsAdapter({
    sessionDir: dir,
    sleepFn: async () => {},
    zcaFactory: async () => ({
      ThreadType: { User: 0, Group: 1 },
      Zalo: class {
        async loginQR(opts, callback) {
          callback({ type: 0, data: { image: 'aGVsbG8=' }, actions: {} });
          return new Promise(() => {}); // login continues in background
        }
      },
    }),
  });
  const result = await adapter.startQrLogin({
    onQr: async () => { throw new Error('admin channel down'); },
  });
  assert.equal(result.qrDelivered, false);
  assert.ok(result.qrPayload.startsWith('data:image/png;base64,'));
  await adapter.disconnect();
});

test('backend sập giữa chừng: khách vẫn nhận trả lời, không im lặng', async () => {
  const bot = makeBot();
  bot.engine.backend = {
    getTrialOffer: async () => { throw Object.assign(new Error('down'), { code: 'UNAVAILABLE' }); },
  };
  const replies = await bot.say('u1', '1');
  assert.ok(replies.join('\n').includes('thử lại sau'));
});

test('menu dùng greeting/menuLabels từ config admin', async () => {
  const bot = makeBot({
    config: { greeting: 'Xin chào từ admin', menuLabels: { trial: 'Thử Gold ngay' } },
  });
  const replies = await bot.say('u1', 'menu');
  const text = replies.join('\n');
  assert.ok(text.includes('Xin chào từ admin'));
  assert.ok(text.includes('1. Thử Gold ngay'));
});

test('createBot nạp config đã sync nhưng override khởi động thắng', () => {
  const store = new MemoryStore();
  store.put('configOverrides', 'current', { prices: { year: 31000, lifetime: 61000 } });
  const bot = createBot({ store, config: { prices: { year: 32000 } } });
  assert.equal(bot.config.prices.year, 32000);
});

test('lệnh unlink từ admin xóa liên kết local của bot', async () => {
  const bot = makeBot();
  await bot.activate('u1', 'tara.locket');
  assert.equal(bot.engine.linksFor('u1').length, 1);
  bot.poller.queueClient.enqueueCommand('unlink', { zaloUserId: 'u1', username: 'tara.locket' });
  await bot.poller.pollOnce();
  assert.equal(bot.engine.linksFor('u1').length, 0);
});
