// zca-js adapter + downloader + image metadata tests with fakes only.
// No real Zalo login, no real network, zca-js package is never imported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { ZcaJsAdapter, normalizeZcaMessage } from '../service/adapter/zca.mjs';
import { createAttachmentDownloader, isPrivateIp } from '../service/adapter/downloader.mjs';
import { parseImageMetadata, imageMetadataGetter } from '../service/adapter/image-metadata.mjs';

const ThreadType = { User: 0, Group: 1 };

function fakeZca({ loginFails = false } = {}) {
  const state = { sent: [], loginCalls: [], qrCalls: [], logoutCalls: 0, listeners: [] };
  class FakeListener extends EventEmitter {
    start() { state.listeners.push(this); }
    stop() { this.stopped = true; }
  }
  const makeApi = () => ({
    listener: new FakeListener(),
    getContext: () => ({
      imei: 'imei-fake', userAgent: 'ua-fake',
      cookie: { toJSON: () => ({ url: 'https://chat.zalo.me', cookies: [{ name: 'a', value: 'b' }] }) },
    }),
    sendMessage: async (content, threadId, type) => {
      state.sent.push({ content, threadId, type });
      return { message: { msgId: 1 }, attachment: [] };
    },
    logout: async () => { state.logoutCalls += 1; return { status: true }; },
  });
  class FakeZalo {
    constructor(options) { state.options = options; }
    async login(credentials) {
      state.loginCalls.push(credentials);
      if (loginFails) throw new Error('session dead');
      return makeApi();
    }
    async loginQR(options, callback) {
      state.qrCalls.push(options);
      callback({
        type: 0,
        data: { code: 'QR-CODE-FAKE', image: 'data:image/png;base64,FAKE' },
        actions: { saveToFile: async () => {}, retry: () => {}, abort: () => {} },
      });
      callback({
        type: 4,
        data: { cookie: { url: 'https://chat.zalo.me', cookies: [] }, imei: 'imei-qr', userAgent: 'ua-qr' },
        actions: null,
      });
      return makeApi();
    }
  }
  return { factory: async () => ({ Zalo: FakeZalo, ThreadType }), state };
}

const tempDir = () => mkdtempSync(join(tmpdir(), 'zalo-bot-test-'));

test('QR login: payload qua kênh admin, phiên lưu 0600, listener gắn sau quét', async () => {
  const dir = tempDir();
  const { factory, state } = fakeZca();
  const qrSeen = [];
  const adapter = new ZcaJsAdapter({
    sessionDir: dir, zcaFactory: factory, sleepFn: async () => {},
  });
  const result = await adapter.startQrLogin({ onQr: async (q) => qrSeen.push(q) });
  assert.equal(result.qrPayload, 'data:image/png;base64,FAKE');
  assert.equal(result.qrDelivered, true);
  assert.equal(qrSeen.length, 1);
  assert.ok(state.qrCalls[0].qrPath.endsWith('qr.png'));
  assert.equal(await adapter.loginPromise, true);
  assert.equal(adapter.state, 'active');
  const session = adapter.loadSession();
  assert.equal(session.imei, 'imei-fake'); // refreshed from getContext
  assert.equal(statSync(join(dir, 'session.json')).mode & 0o777, 0o600);
  assert.equal(typeof state.options.imageMetadataGetter, 'function');
  await adapter.disconnect();
});

test('connect bằng phiên đã lưu; không phiên -> needs-relogin, không tự mở QR', async () => {
  const dir = tempDir();
  const { factory, state } = fakeZca();
  const adapter = new ZcaJsAdapter({ sessionDir: dir, zcaFactory: factory, sleepFn: async () => {} });
  assert.deepEqual(await adapter.connect(), { connected: false, needsQr: true });
  assert.equal(adapter.state, 'needs-relogin');
  assert.equal(state.qrCalls.length, 0);
  adapter.saveSession({ cookie: { cookies: [] }, imei: 'i1', userAgent: 'ua1' });
  assert.deepEqual(await adapter.connect(), { connected: true, needsQr: false });
  assert.equal(state.loginCalls[0].imei, 'i1');
  assert.equal(adapter.state, 'active');
  await adapter.disconnect();
});

test('listener: chỉ tin riêng, bỏ isSelf/nhóm/trùng, đính kèm thành event.attachment', async () => {
  const dir = tempDir();
  const { factory } = fakeZca();
  const adapter = new ZcaJsAdapter({ sessionDir: dir, zcaFactory: factory, sleepFn: async () => {} });
  adapter.saveSession({ cookie: { cookies: [] }, imei: 'i1', userAgent: 'ua1' });
  const events = [];
  adapter.onMessage(async (e) => events.push(e));
  await adapter.connect();
  const listener = adapter.api.listener;
  const msg = (over) => ({
    type: ThreadType.User, isSelf: false, threadId: 'user-9',
    data: { msgId: 'm1', uidFrom: 'user-9', ts: '1700000000000', content: 'xin chào' },
    ...over,
  });
  listener.emit('message', msg());
  listener.emit('message', msg()); // duplicate msgId
  listener.emit('message', msg({ isSelf: true, data: { msgId: 'm2', content: 'của mình' } }));
  listener.emit('message', msg({ type: ThreadType.Group, data: { msgId: 'm3', content: 'nhóm' } }));
  listener.emit('message', msg({
    data: {
      msgId: 'm4', uidFrom: 'user-9', ts: '1700000001000',
      content: {
        title: 'khung.png', href: 'https://files.example/khung.png',
        params: JSON.stringify({ fileSize: 4321 }),
      },
    },
  }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(events.length, 2);
  assert.equal(events[0].text, 'xin chào');
  assert.equal(events[0].zaloUserId, 'user-9');
  assert.deepEqual(events[1].attachment,
    { url: 'https://files.example/khung.png', fileName: 'khung.png', size: 4321 });
  assert.equal(normalizeZcaMessage(msg({ type: ThreadType.Group }), ThreadType), null);
  await adapter.disconnect();
});

test('sendText/sendAttachment qua sendMessage ThreadType.User; logout xóa phiên', async () => {
  const dir = tempDir();
  const { factory, state } = fakeZca();
  const adapter = new ZcaJsAdapter({ sessionDir: dir, zcaFactory: factory, sleepFn: async () => {} });
  adapter.saveSession({ cookie: { cookies: [] }, imei: 'i1', userAgent: 'ua1' });
  await adapter.connect();
  await adapter.sendText('user-9', 'chào bạn');
  await adapter.sendAttachment('user-9', { msg: 'ảnh', attachments: ['/tmp/a.png'] });
  assert.equal(state.sent[0].type, ThreadType.User);
  assert.deepEqual(state.sent[1].content, { msg: 'ảnh', attachments: ['/tmp/a.png'] });
  await adapter.logout();
  assert.equal(state.logoutCalls, 1);
  assert.equal(adapter.state, 'needs-relogin');
  assert.equal(existsSync(join(dir, 'session.json')), false);
  await adapter.disconnect();
});

test('reconnect: backoff có trần, hết lượt -> needs-relogin; khóa listener một tiến trình', async () => {
  const dir = tempDir();
  const { factory } = fakeZca({ loginFails: true });
  const delays = [];
  const adapter = new ZcaJsAdapter({
    sessionDir: dir, zcaFactory: factory, maxReconnectAttempts: 2,
    sleepFn: async (ms) => { delays.push(ms); },
  });
  adapter.saveSession({ cookie: { cookies: [] }, imei: 'i1', userAgent: 'ua1' });
  // Seed an api manually via QR path would need login; instead simulate a
  // dropped listener after a successful connect with a working factory.
  const ok = fakeZca();
  adapter.zcaFactory = ok.factory;
  await adapter.connect();
  assert.equal(adapter.state, 'active');
  adapter.zcaFactory = factory; // reconnect logins now fail
  adapter.zalo = null;
  adapter.api.listener.emit('closed', 1006, 'lost');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(adapter.state, 'needs-relogin');
  assert.ok(delays.length >= 1 && delays.every((d) => d <= 120000));
  // Second adapter on same session dir cannot take the lock.
  const other = new ZcaJsAdapter({ sessionDir: dir, zcaFactory: ok.factory, sleepFn: async () => {} });
  await assert.rejects(other.connect(), /khóa listener/);
  await adapter.disconnect();
});

test('imageMetadataGetter thuần JS: PNG/JPEG, file lạ -> null', async () => {
  const png = new Uint8Array(33);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  png.set([0, 0, 0, 13], 8);
  png.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  const view = new DataView(png.buffer);
  view.setUint32(16, 1080); view.setUint32(20, 720);
  assert.deepEqual(parseImageMetadata(png, 999), { width: 1080, height: 720, size: 999 });

  const jpeg = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0 len 4
    0xff, 0xc0, 0x00, 0x09, 0x08, 0x02, 0xd0, 0x04, 0x38, 0x01, 0x01, // SOF0 1080x720
  ]);
  assert.deepEqual(parseImageMetadata(jpeg, 555), { width: 1080, height: 720, size: 555 });
  assert.equal(parseImageMetadata(new Uint8Array([1, 2, 3])), null);

  const dir = tempDir();
  const path = join(dir, 'a.png');
  writeFileSync(path, png);
  const meta = await imageMetadataGetter(path);
  assert.equal(meta.width, 1080);
  assert.equal(meta.size, png.length);
  assert.equal(await imageMetadataGetter(join(dir, 'missing.png')), null);
});

test('downloader: https + allowlist + trần dung lượng + redirect kiểm tra lại', async () => {
  const publicLookup = async () => [{ address: '203.0.113.10' }];
  const okFetch = async () => ({
    ok: true, status: 200,
    headers: { get: (h) => (h === 'content-length' ? '4' : null) },
    arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
  });
  const download = createAttachmentDownloader({
    allowedHosts: ['files.example'], fetchImpl: okFetch, lookupImpl: publicLookup,
  });
  assert.deepEqual([...await download({ url: 'https://files.example/a.png', maxBytes: 10 })], [1, 2, 3, 4]);
  await assert.rejects(download({ url: 'http://files.example/a.png', maxBytes: 10 }), /Liên kết tệp chưa được hỗ trợ/);
  await assert.rejects(download({ url: 'https://evil.example/a.png', maxBytes: 10 }), /chỉ nhận tệp từ nguồn được hỗ trợ/);
  await assert.rejects(download({ url: 'https://127.0.0.1/a.png', maxBytes: 10 }));
  await assert.rejects(download({ url: 'https://files.example/a.png', maxBytes: 3 }), /vượt giới hạn/);

  // Redirect to a disallowed host is refused at the second hop.
  const redirectFetch = async () => ({
    ok: false, status: 302,
    headers: { get: (h) => (h === 'location' ? 'https://evil.example/x.png' : null) },
  });
  const download2 = createAttachmentDownloader({
    allowedHosts: ['files.example'], fetchImpl: redirectFetch, lookupImpl: publicLookup,
  });
  await assert.rejects(download2({ url: 'https://files.example/a.png', maxBytes: 10 }), /chỉ nhận tệp từ nguồn được hỗ trợ/);

  // DNS landing on a private IP is refused even for an allowed hostname.
  const download3 = createAttachmentDownloader({
    allowedHosts: ['files.example'], fetchImpl: okFetch,
    lookupImpl: async () => [{ address: '192.168.1.5' }],
  });
  await assert.rejects(download3({ url: 'https://files.example/a.png', maxBytes: 10 }), /không được phép/);
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('8.8.8.8'), false);
});

test('normalizeZcaMessage: displayName từ data.dName khi có, vắng thì không bịa', () => {
  const base = {
    type: ThreadType.User, isSelf: false, threadId: 'user-9',
    data: { msgId: 'm9', uidFrom: 'user-9', ts: '1700000000000', content: 'xin chào', dName: '  Tên Khách  ' },
  };
  const withName = normalizeZcaMessage(base, ThreadType);
  assert.equal(withName.displayName, 'Tên Khách');
  assert.equal(withName.text, 'xin chào');
  const noName = normalizeZcaMessage(
    { ...base, data: { ...base.data, dName: undefined } }, ThreadType);
  assert.ok(!('displayName' in noName));
  const blankName = normalizeZcaMessage(
    { ...base, data: { ...base.data, dName: '   ' } }, ThreadType);
  assert.ok(!('displayName' in blankName));
});
