// Shared helpers: Vietnamese text normalization, formatting, safe logging.

/** Remove Vietnamese diacritics + lowercase, for command/keyword matching. */
export function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().trim().replace(/\s+/g, ' ')
    .replace(/^([0-9]+)[.)]$/, '$1') // "1." / "1)" still pick item 1
    .replace(/[!?.,;:~]+$/g, '').trim(); // trailing punctuation on keywords
}

export function formatVnd(amount) {
  return `${Number(amount).toLocaleString('vi-VN')}đ`;
}

/** Format an ISO timestamp in Asia/Ho_Chi_Minh for customer messages. */
export function formatTimeVN(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d) + ' (giờ Việt Nam)';
}

const SECRET_KEY = /(token|secret|password|passwd|api[_-]?key|access[_-]?code|code|qr|session|cookie|authorization)/i;

/** Deep-redact anything that looks like a secret before logging. */
export function redact(value, depth = 0) {
  if (depth > 6) return '[...]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) ? '[đã che]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // Long opaque strings (tokens / QR payloads / sealed codes) never log raw.
    if (/^[A-Za-z0-9+/=_-]{40,}$/.test(value)) return '[đã che]';
    return value.replace(/(Bearer\s+)\S+/gi, '$1[đã che]');
  }
  return value;
}

/** Logger that redacts by construction. `sink` receives one string per line. */
export function createLogger(sink = (line) => console.log(line)) {
  const write = (level, msg, meta) => {
    const safe = meta === undefined ? '' : ' ' + JSON.stringify(redact(meta));
    sink(`[${level}] ${msg}${safe}`);
  };
  return {
    info: (m, meta) => write('info', m, meta),
    warn: (m, meta) => write('warn', m, meta),
    error: (m, meta) => write('error', m, meta),
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let counter = 0;
export function newId(prefix = 'id') {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
