// Authenticated event intake — SERVER-SIDE enqueue shape only.
// The phone is behind NAT (Termux) and opens NO inbound port. Website/admin
// events are enqueued server-side (this HMAC check runs there) and the bot
// picks them up by outbound polling (see polling/). There is deliberately no
// public arbitrary-send endpoint: only allowlisted event types are accepted,
// and a chat command like "duyệt" does nothing anywhere in this system.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NOTIFICATION_EVENTS } from '../notifications/notifications.mjs';

export function signEvent(secret, timestamp, nonce, body) {
  return createHmac('sha256', secret).update(`${timestamp}.${nonce}.${body}`).digest('hex');
}

/**
 * Verify + accept one event into the queue store.
 * headers: { 'x-signature', 'x-timestamp', 'x-nonce' }; body: raw JSON string.
 * Returns { ok, status, reason? } — never sends messages itself.
 */
export function acceptEvent({ store, secret, headers, body, now = () => Date.now(), windowMs = 5 * 60 * 1000, enqueue }) {
  const signature = headers['x-signature'] ?? '';
  const timestamp = headers['x-timestamp'] ?? '';
  const nonce = headers['x-nonce'] ?? '';
  if (!secret || !signature || !timestamp || !nonce) return { ok: false, status: 401, reason: 'missing-auth' };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now() - ts) > windowMs) return { ok: false, status: 401, reason: 'stale-timestamp' };
  const expected = signEvent(secret, timestamp, nonce, body);
  const a = Buffer.from(signature); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, status: 401, reason: 'bad-signature' };
  let event;
  try { event = JSON.parse(body); } catch { return { ok: false, status: 400, reason: 'bad-json' }; }
  if (!NOTIFICATION_EVENTS.includes(event.type)) return { ok: false, status: 400, reason: 'event-not-allowed' };
  // Anti-replay: each nonce accepted once. Burn it only after the request
  // is otherwise valid, so a malformed request cannot DoS a legit retry.
  if (!store.putIfAbsent('nonces', nonce, { at: new Date(now()).toISOString() })) {
    return { ok: false, status: 409, reason: 'replay' };
  }
  enqueue(event.type, event.payload ?? {});
  return { ok: true, status: 202 };
}

export function healthStatus({ adapter, notifications, lastEventAt }) {
  return {
    ok: true,
    connection: adapter?.state ?? 'disconnected',
    queuedNotifications: notifications?.pendingCount() ?? 0,
    lastEventAt: lastEventAt ?? null,
  };
}
