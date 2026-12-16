// HTTP contract tests with a fake fetch — no live network, no real token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { BotHttpClient, signBotRequest } from '../service/http/bot-client.mjs';
import { HttpBackendClient, BackendError } from '../service/business/backend.mjs';
import { HttpManagementBackend, ManagementBackendError } from '../service/src/management/backend-client.mjs';
import { HttpQueueClient } from '../service/polling/poller.mjs';

const TOKEN = 'test-bot-token-not-real';

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init, calls.length);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body,
});

test('ký request đúng hợp đồng: Bearer + timestamp + nonce + HMAC hex(sha256(token))', async () => {
  const fetchImpl = fakeFetch(async () => jsonRes({ ok: true, data: { hello: 1 } }));
  const client = new BotHttpClient({
    baseUrl: 'https://customer.example', token: TOKEN, fetchImpl,
    now: () => 1_700_000_000_000, nonceFn: () => 'abc123',
  });
  const data = await client.post('trial-offer', { a: 1 });
  assert.deepEqual(data, { hello: 1 });
  const { url, init } = fetchImpl.calls[0];
  assert.equal(url, 'https://customer.example/api/bot/trial-offer');
  assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(init.headers['x-bot-timestamp'], '1700000000');
  assert.equal(init.headers['x-bot-nonce'], 'abc123');
  const key = createHash('sha256').update(TOKEN).digest('hex');
  const expected = createHmac('sha256', key)
    .update(`1700000000.abc123.${init.body}`).digest('hex');
  assert.equal(init.headers['x-bot-signature'], expected);
  assert.equal(signBotRequest(TOKEN, '1700000000', 'abc123', init.body), expected);
  assert.ok(!JSON.stringify(init.headers).includes('secret'));
});

test('HttpBackendClient: đủ action theo hợp đồng', async () => {
  const fetchImpl = fakeFetch(async (url) => {
    const action = url.split('/').pop();
    if (action === 'orders') return jsonRes({ ok: true, data: { orders: [{ id: 'o1' }] } });
    if (action === 'verify-access-code') return jsonRes({ ok: true, data: { ok: true } });
    if (action === 'check-permission') return jsonRes({ ok: true, data: { allowed: true } });
    return jsonRes({ ok: true, data: { action } });
  });
  const backend = new HttpBackendClient({ baseUrl: 'https://customer.example/', token: TOKEN, fetchImpl });
  await backend.getTrialOffer();
  await backend.checkUsername({ username: 'a.b', zaloUserId: 'u1' });
  await backend.createTrialOrder({ idempotencyKey: 'k', zaloUserId: 'u1', username: 'a.b', packageCode: 'trial_24h', source: 'zalo' });
  await backend.getOrderStatus({ idempotencyKey: 'k', zaloUserId: 'u1' });
  assert.deepEqual(await backend.verifyAccessCode({ username: 'a.b', code: 'x', zaloUserId: 'u1' }), { ok: true });
  assert.equal((await backend.checkPermission({ zaloUserId: 'u1', username: 'a.b', action: 'view' })).allowed, true);
  await backend.getAccount({ username: 'a.b', zaloUserId: 'u1' });
  assert.deepEqual(await backend.getOrders({ zaloUserId: 'u1' }), [{ id: 'o1' }]);
  await backend.createSupport({ zaloUserId: 'u1', text: 'giúp mình' });
  const actions = fetchImpl.calls.map((c) => c.url.split('/api/bot/')[1]);
  assert.deepEqual(actions, [
    'trial-offer', 'check-username', 'create-trial-order', 'order-status',
    'verify-access-code', 'check-permission', 'account', 'orders', 'support-create',
  ]);
});

test('create-trial-order: timeout/mạng/5xx -> AMBIGUOUS, không tự gửi lại', async () => {
  for (const handler of [
    async () => { throw new Error('socket hang up'); },
    async () => jsonRes({ garbage: true }, 502),
    async () => ({ ok: false, status: 500, json: async () => { throw new Error('no json'); } }),
  ]) {
    const fetchImpl = fakeFetch(handler);
    const backend = new HttpBackendClient({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
    await assert.rejects(
      backend.createTrialOrder({ idempotencyKey: 'k', zaloUserId: 'u1', username: 'a.b' }),
      (err) => err instanceof BackendError && err.code === 'AMBIGUOUS');
    assert.equal(fetchImpl.calls.length, 1); // never auto-retry issuance
  }
});

test('lỗi backend ánh xạ mã; mã lạ -> UNAVAILABLE, không lộ token', async () => {
  const fetchImpl = fakeFetch(async (url) => {
    if (url.endsWith('order-status')) {
      return jsonRes({ ok: false, error: { code: 'NOT_FOUND', message: 'Không thấy đơn' } }, 404);
    }
    if (url.endsWith('check-permission')) {
      return jsonRes({ ok: false, error: { code: 'FORBIDDEN', message: 'Không có quyền' } }, 403);
    }
    return jsonRes({ ok: false, error: { code: 'PROVIDER_RAW_XYZ', message: `token=${TOKEN}` } }, 500);
  });
  const backend = new HttpBackendClient({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  assert.equal(await backend.getOrderStatus({ idempotencyKey: 'k' }), null);
  assert.equal((await backend.checkPermission({ zaloUserId: 'u', username: 'a' })).allowed, false);
  await assert.rejects(backend.getTrialOffer(), (err) => {
    assert.equal(err.code, 'UNAVAILABLE');
    assert.ok(!err.message.includes(TOKEN));
    return true;
  });
});

test('HttpManagementBackend: POST management {method,params}, ghi mơ hồ -> AMBIGUOUS', async () => {
  const fetchImpl = fakeFetch(async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.method === 'createNote') throw new Error('network down');
    return jsonRes({ ok: true, data: { method: body.method, params: body.params } });
  });
  const mgmt = new HttpManagementBackend({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  // getAccount is the separate 'account' action, NOT a management method:
  // the customer management allowlist has no getAccount/checkPermission.
  await mgmt.getAccount({ zaloUserId: 'u1', username: 'a.b' });
  assert.ok(fetchImpl.calls[0].url.endsWith('/api/bot/account'));
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body), { zaloUserId: 'u1', username: 'a.b' });
  await assert.rejects(
    mgmt.createNote({ zaloUserId: 'u1', username: 'a.b', text: 'hi' }),
    (err) => err instanceof ManagementBackendError && err.code === 'AMBIGUOUS');
  // Read failure is UNAVAILABLE, not ambiguous.
  const failing = new HttpManagementBackend({
    baseUrl: 'https://customer.example', token: TOKEN,
    fetchImpl: async () => { throw new Error('down'); },
  });
  await assert.rejects(failing.listNotes({ zaloUserId: 'u1', username: 'a.b' }),
    (err) => err.code === 'UNAVAILABLE');
});

test('HttpQueueClient: endpoint admin Worker, Bearer, bóc envelope', async () => {
  const fetchImpl = fakeFetch(async (url) => {
    if (url.endsWith('/poll')) return jsonRes({ ok: true, data: { items: [{ id: 'c1', type: 'test_send', payload: {} }] } });
    return jsonRes({ ok: true, data: { ok: true } });
  });
  const queue = new HttpQueueClient({ baseUrl: 'https://admin.example', token: TOKEN, fetchImpl });
  assert.equal((await queue.poll())[0].id, 'c1');
  await queue.ack('c1');
  await queue.postHeartbeat({ connection: 'active', version: '0.1.0', queuedNotifications: 0, lastEventAt: null });
  await queue.putTransientQr({ qrPayload: 'QR-SECRET', expiresAt: '2026-12-16T00:02:00Z' });
  await queue.sendResult({ notificationId: 'n1', ok: true });
  await queue.postEvent({ eventId: 'e1', type: 'disconnect', payload: {} });
  const paths = fetchImpl.calls.map((c) => c.url.replace('https://admin.example', ''));
  assert.deepEqual(paths, [
    '/api/bot/poll', '/api/bot/ack', '/api/bot/heartbeat',
    '/api/bot/qr', '/api/bot/send-result', '/api/bot/event',
  ]);
  for (const call of fetchImpl.calls) {
    assert.equal(call.init.headers.authorization, `Bearer ${TOKEN}`);
  }
  const heartbeat = JSON.parse(fetchImpl.calls[2].init.body);
  assert.equal(heartbeat.status.connection, 'active');
});

test('baseUrl không https bị từ chối', () => {
  assert.throws(() => new BotHttpClient({ baseUrl: 'http://evil.example', token: TOKEN }));
  assert.throws(() => new HttpBackendClient({ baseUrl: 'https://customer.example', token: '' }));
});

test('HttpManagementBackend: overview/access-code là POST action riêng đúng hợp đồng', async () => {
  const fetchImpl = fakeFetch(async (url) => {
    if (url.endsWith('/api/bot/overview')) {
      return jsonRes({ ok: true, data: { accounts: [{ username: 'a.b', plan: 'trial', active: true, expiresAt: '2026-12-17T01:00:00Z', accessExpiresAt: null }] } });
    }
    if (url.endsWith('/api/bot/access-code')) {
      return jsonRes({ ok: true, data: { accessCode: null, unavailable: true } });
    }
    return jsonRes({ ok: false, error: { code: 'NOT_FOUND', message: 'Không thấy' } }, 404);
  });
  const mgmt = new HttpManagementBackend({ baseUrl: 'https://customer.example', token: TOKEN, fetchImpl });
  const overview = await mgmt.getOverview({ zaloUserId: 'u1' });
  assert.equal(overview.accounts[0].username, 'a.b');
  assert.deepEqual(JSON.parse(fetchImpl.calls[0].init.body), { zaloUserId: 'u1' });
  const code = await mgmt.getAccessCode({ zaloUserId: 'u1', username: 'a.b' });
  assert.deepEqual(code, { accessCode: null, unavailable: true });
  assert.deepEqual(JSON.parse(fetchImpl.calls[1].init.body), { zaloUserId: 'u1', username: 'a.b' });
  assert.ok(fetchImpl.calls[1].url.endsWith('/api/bot/access-code'));
  // Lỗi đọc là UNAVAILABLE/FORBIDDEN ánh xạ như cũ, không mơ hồ ghi
  const failing = new HttpManagementBackend({
    baseUrl: 'https://customer.example', token: TOKEN,
    fetchImpl: async () => { throw new Error('down'); },
  });
  await assert.rejects(failing.getAccessCode({ zaloUserId: 'u1', username: 'a.b' }),
    (err) => err instanceof ManagementBackendError && err.code === 'UNAVAILABLE');
  await assert.rejects(failing.getOverview({ zaloUserId: 'u1' }),
    (err) => err.code === 'UNAVAILABLE');
});
