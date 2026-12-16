// Signed HTTP client for the bot backend contract (customer web) and the
// admin Worker queue. Contract (agreed 16/12/2026, docs/INTEGRATION.md):
//   POST {baseUrl}/api/bot/{action}   JSON body
//   Authorization: Bearer <ZALO_BOT_TOKEN>
//   x-bot-timestamp: unix seconds
//   x-bot-nonce: random hex (anti-replay)
//   x-bot-signature: HMAC-SHA256(key = hex(sha256(token)),
//                    msg = `${timestamp}.${nonce}.${rawBody}`) as hex.
//                    The HMAC key material is the lowercase hex string itself.
//   Response: { ok:true, data } | { ok:false, error:{ code, message } }
// The token never appears in logs/errors returned from here.
import { createHash, createHmac, randomBytes } from 'node:crypto';

export class BotHttpError extends Error {
  constructor(code, message, status = null) {
    super(message ?? code);
    this.code = code;
    this.status = status;
  }
}

export function signBotRequest(token, timestamp, nonce, rawBody) {
  const key = createHash('sha256').update(String(token)).digest('hex');
  return createHmac('sha256', key)
    .update(`${timestamp}.${nonce}.${rawBody}`)
    .digest('hex');
}

function assertBaseUrl(baseUrl) {
  let url;
  try { url = new URL(String(baseUrl).trim()); } catch { throw new Error('Địa chỉ backend bot không hợp lệ'); }
  const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Địa chỉ backend bot phải là https');
  }
  if (url.username || url.password) throw new Error('Địa chỉ backend bot không được chứa thông tin đăng nhập');
  if (url.search || url.hash) throw new Error('Địa chỉ backend bot không được chứa tham số truy vấn');
  // Operators often paste the full API root; actions are appended as
  // /api/bot/{action}, so a trailing /api/bot would double the path.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api\/bot$/, '');
  return `${url.origin}${path}`;
}

// Codes the customer web / admin Worker actually emit (verified against
// zalo-bot-api.ts 2026-12-16). Unknown codes collapse to UNAVAILABLE, but
// the customer's diagnostic UNAVAILABLE_<suffix> form is preserved so logs
// can tell a DB/provider failure apart from a plain outage. RATE_LIMIT is
// the customer's spelling; it is normalized to RATE_LIMITED internally.
const KNOWN_CODES = new Set([
  'FORBIDDEN', 'EXPIRED', 'QUOTA_FULL', 'BODY_TOO_LARGE', 'INVALID_IMAGE',
  'INVALID_INPUT', 'INVALID_CODE', 'NOT_FOUND', 'TIMEOUT', 'AMBIGUOUS',
  'UNAVAILABLE', 'UNAUTHORIZED', 'RATE_LIMITED', 'CONFLICT', 'REVIEW',
  'NOT_ELIGIBLE', 'INELIGIBLE', 'ALREADY_EXISTS', 'PENDING_ORDER',
  'NOT_INSTALLED', 'UNSUPPORTED',
]);

export function normalizeBotErrorCode(code) {
  const raw = String(code ?? '');
  if (raw === 'RATE_LIMIT') return 'RATE_LIMITED';
  if (KNOWN_CODES.has(raw)) return raw;
  if (/^UNAVAILABLE_[A-Z0-9_]{1,48}$/.test(raw)) return raw;
  return 'UNAVAILABLE';
}

function safeMessage(message, fallback) {
  const text = String(message ?? '').slice(0, 500);
  // Backend messages are customer-safe Vietnamese by contract; still strip
  // anything token-shaped before it can reach a customer or a log.
  if (!text || /bearer\s|token\s*[:=]|secret|api[_-]?key/i.test(text)) return fallback;
  return text;
}

export class BotHttpClient {
  constructor({ baseUrl, token, fetchImpl = globalThis.fetch, timeoutMs = 15000,
    now = () => Date.now(), nonceFn = () => randomBytes(16).toString('hex'),
    signed = true } = {}) {
    if (!baseUrl) throw new Error('Thiếu địa chỉ backend bot');
    // A token pasted into .env with stray whitespace would hash differently
    // server-side and fail every request as UNAUTHORIZED; trim it once here.
    const cleanToken = typeof token === 'string' ? token.trim() : token;
    if (!cleanToken) throw new Error('Thiếu token bot');
    if (typeof fetchImpl !== 'function') throw new Error('Môi trường không có fetch');
    this.baseUrl = assertBaseUrl(baseUrl);
    this.token = cleanToken;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000;
    this.now = now;
    this.nonceFn = nonceFn;
    this.signed = signed;
  }

  /**
   * POST one action, return `data`. Throws BotHttpError with a stable code.
   * ambiguousOnFailure: network timeout / connection loss / 5xx / unreadable
   * body mean the server may already have applied the write, so the outcome
   * is AMBIGUOUS ("Cần kiểm tra") — callers must never auto-retry issuance.
   * This client itself never retries.
   */
  async post(action, body = {}, { ambiguousOnFailure = false } = {}) {
    const rawBody = JSON.stringify(body ?? {});
    const timestamp = String(Math.floor(this.now() / 1000));
    const nonce = this.nonceFn();
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${this.token}`,
    };
    if (this.signed) {
      headers['x-bot-timestamp'] = timestamp;
      headers['x-bot-nonce'] = nonce;
      headers['x-bot-signature'] = signBotRequest(this.token, timestamp, nonce, rawBody);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res;
    let parsed = null;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/bot/${action}`, {
        method: 'POST', headers, body: rawBody, signal: controller.signal,
      });
      // The timeout covers reading the body too: a gateway that sends
      // headers then stalls must not hang the conversation forever.
      try { parsed = await res.json(); } catch (err) {
        if (err?.name === 'AbortError') throw err;
        parsed = null;
      }
    } catch (err) {
      const timedOut = err?.name === 'AbortError';
      if (ambiguousOnFailure) {
        throw new BotHttpError('AMBIGUOUS', 'Hệ thống chưa xác nhận kết quả. Cần kiểm tra.');
      }
      throw new BotHttpError(timedOut ? 'TIMEOUT' : 'UNAVAILABLE',
        'Hệ thống đang bận hoặc mất kết nối. Bạn thử lại sau ít phút nhé.');
    } finally {
      clearTimeout(timer);
    }
    if (parsed?.ok === true) return parsed.data ?? null;
    if (parsed?.ok === false && parsed.error) {
      const code = normalizeBotErrorCode(parsed.error.code);
      // A 5xx envelope on a write (other than the definitive
      // NOT_INSTALLED) may mean the provider applied it before failing:
      // surface AMBIGUOUS so the customer is told "Cần kiểm tra", never
      // "chưa gửi được, thử lại" (which invites a duplicate write).
      if (ambiguousOnFailure && res.status >= 500 && code !== 'NOT_INSTALLED') {
        throw new BotHttpError('AMBIGUOUS', 'Hệ thống chưa xác nhận kết quả. Cần kiểm tra.', res.status);
      }
      throw new BotHttpError(code,
        safeMessage(parsed.error.message, 'Hệ thống chưa thực hiện được yêu cầu này.'),
        res.status);
    }
    // No contract-shaped body: 5xx / gateway garbage. For writes the outcome
    // is unknown; for reads it is simply unavailable. 429 is definitive
    // (rate limit is checked before the write runs), never ambiguous.
    if (res.status === 429) {
      throw new BotHttpError('RATE_LIMITED', 'Thao tác quá nhanh. Vui lòng chờ một phút.', res.status);
    }
    if (ambiguousOnFailure && (res.status >= 500 || res.status === 408)) {
      throw new BotHttpError('AMBIGUOUS', 'Hệ thống chưa xác nhận kết quả. Cần kiểm tra.', res.status);
    }
    if (res.status === 401 || res.status === 403) {
      throw new BotHttpError('UNAUTHORIZED', 'Bot chưa được hệ thống xác thực.', res.status);
    }
    if (res.status === 404) throw new BotHttpError('NOT_FOUND', 'Không tìm thấy dữ liệu.', res.status);
    throw new BotHttpError('UNAVAILABLE', 'Hệ thống đang bận. Bạn thử lại sau ít phút nhé.', res.status);
  }
}
