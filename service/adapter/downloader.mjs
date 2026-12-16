// Attachment downloader for files customers send in private Zalo chat.
// Only URLs handed over by the adapter are fetched (never URLs typed by
// customers — the management handler enforces that). Guards:
//   - https only, no credentials in URL (validate.mjs checks, reused)
//   - optional host allowlist (config.attachmentHosts), re-checked on
//     every redirect hop; redirects to a disallowed host are refused
//   - DNS resolution must not land on a private/loopback/link-local IP
//     (SSRF / rebinding guard), checked per hop
//   - hard size cap enforced while streaming, plus content-length pre-check
//   - timeout; bytes are returned in memory only, never written to disk
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { validateAttachmentUrl } from '../src/management/validate.mjs';

export function isPrivateIp(ip) {
  const value = String(ip ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (isIP(mapped) === 4) return isPrivateIp(mapped);
    // Hex form ::ffff:7f00:1 is 127.0.0.1 in disguise.
    const hex = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
      const hi = parseInt(hex[1], 16); const lo = parseInt(hex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return true;
  }
  if (isIP(value) === 4) {
    const [a, b] = value.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 169 && b === 254)
      || (a === 100 && b >= 64 && b <= 127) // CGNAT
      || a >= 224; // multicast / reserved
  }
  if (isIP(value) === 6) {
    return value === '::1' || value === '::'
      || value.startsWith('fe8') || value.startsWith('fe9')
      || value.startsWith('fea') || value.startsWith('feb') // fe80::/10
      || value.startsWith('fc') || value.startsWith('fd'); // fc00::/7
  }
  return true; // unparseable: refuse
}

async function defaultLookup(hostname) {
  return lookup(hostname, { all: true, verbatim: true });
}

export function createAttachmentDownloader({
  allowedHosts = [], // array, or () => array (live config)
  fetchImpl = globalThis.fetch,
  lookupImpl = defaultLookup,
  maxRedirects = 3,
  timeoutMs = 20000,
} = {}) {
  const hosts = () => (typeof allowedHosts === 'function' ? allowedHosts() : allowedHosts) ?? [];

  async function assertPublicHost(hostname) {
    if (isIP(hostname)) {
      if (isPrivateIp(hostname)) throw new Error('Địa chỉ file không được phép');
      return;
    }
    let records;
    try {
      records = await lookupImpl(hostname);
    } catch {
      throw new Error('Không phân giải được địa chỉ file');
    }
    const list = Array.isArray(records) ? records : [records];
    if (!list.length || list.some((r) => isPrivateIp(r.address ?? r))) {
      throw new Error('Địa chỉ file không được phép');
    }
  }

  return async function downloadAttachment({ url, maxBytes }) {
    if (!Number.isFinite(maxBytes) || maxBytes <= 0) throw new Error('Thiếu giới hạn dung lượng file');
    let current = String(url ?? '');
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const check = validateAttachmentUrl(current, { allowedHosts: hosts() });
      if (!check.ok) throw new Error(check.error);
      const parsed = new URL(check.url);
      await assertPublicHost(parsed.hostname);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl(check.url, { redirect: 'manual', signal: controller.signal });
      } catch {
        clearTimeout(timer);
        throw new Error('Tải file thất bại');
      }
      try {
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers?.get?.('location');
          try { await res.body?.cancel?.(); } catch { /* already closed */ }
          if (!location || hop === maxRedirects) throw new Error('File chuyển hướng quá nhiều lần');
          current = new URL(location, check.url).toString(); // re-validated next hop
          continue;
        }
        if (!res.ok) throw new Error(`Tải file thất bại (HTTP ${res.status})`);
        const declared = Number(res.headers?.get?.('content-length') ?? NaN);
        if (Number.isFinite(declared) && declared > maxBytes) {
          throw new Error('File vượt giới hạn dung lượng');
        }
        // The abort timer stays armed while streaming: a slow-drip body
        // must not hang the conversation past timeoutMs.
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const chunks = [];
          let total = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
              try { await reader.cancel(); } catch { /* already closed */ }
              throw new Error('File vượt giới hạn dung lượng');
            }
            chunks.push(value);
          }
          const out = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
          return out;
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) throw new Error('File vượt giới hạn dung lượng');
        return buf;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error('File chuyển hướng quá nhiều lần');
  };
}
