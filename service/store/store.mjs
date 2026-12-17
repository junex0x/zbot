// Persistent store abstraction.
// Collections: conversations, links, orders, processedEvents, notifications,
// supportRequests, audit, nonces, processedCommands, configOverrides, meta.
// Implementations: MemoryStore (tests), FileStore (JSON file, atomic replace,
// survives restart on the phone), SupabaseStore (interface stub — TODO wire to
// the draft migrations; never run live writes from here without approval).
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';

export const COLLECTIONS = [
  'conversations', 'links', 'orders', 'processedEvents', 'notifications',
  'supportRequests', 'audit', 'nonces', 'processedCommands', 'configOverrides', 'meta',
  'accessCodeAttempts', 'takeovers', 'pausedCustomers', 'deliveries',
];

function emptyState() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, {}]));
}

export class MemoryStore {
  constructor(state) { this.state = state ?? emptyState(); }
  get(coll, key) { return this.state[coll][key] ?? null; }
  put(coll, key, value) { this.state[coll][key] = value; this.persist(); return value; }
  delete(coll, key) { delete this.state[coll][key]; this.persist(); }
  all(coll) { return Object.values(this.state[coll]); }
  find(coll, pred) { return this.all(coll).filter(pred); }
  /** Insert only if absent. Returns true when inserted (dedupe primitive). */
  putIfAbsent(coll, key, value) {
    if (this.state[coll][key] !== undefined) return false;
    this.state[coll][key] = value; this.persist(); return true;
  }
  /**
   * Drop dedupe/terminal records older than cutoffMs so the phone's JSON
   * state (rewritten on every put) cannot grow without bound. Links,
   * orders, conversations and open support requests are never pruned.
   */
  pruneOld(cutoffMs) {
    let removed = 0;
    const prune = (coll, when) => {
      for (const [key, value] of Object.entries(this.state[coll] ?? {})) {
        const at = Date.parse(when(value) ?? '');
        if (Number.isFinite(at) && at < cutoffMs) {
          delete this.state[coll][key]; removed += 1;
        }
      }
    };
    prune('processedEvents', (v) => v?.at);
    prune('processedCommands', (v) => v?.at);
    prune('nonces', (v) => v?.at);
    prune('notifications', (v) => (v?.status === 'sent' || v?.status === 'failed') ? v.updatedAt : null);
    if (removed) this.persist();
    return removed;
  }
  persist() {}
}

export class FileStore extends MemoryStore {
  constructor(path) {
    let state = emptyState();
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        state = emptyState();
        for (const coll of COLLECTIONS) {
          if (parsed?.[coll] && typeof parsed[coll] === 'object' && !Array.isArray(parsed[coll])) {
            state[coll] = parsed[coll];
          }
        }
      } catch {
        // Corrupt file: keep it for forensics instead of silently wiping
        // links/orders, then start empty rather than crash-loop.
        try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* best effort */ }
        console.error('Tệp trạng thái bot bị hỏng, đã đổi tên giữ lại và bắt đầu trạng thái mới.');
      }
    }
    super(state);
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
  }
  persist() {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* mode only applies on create */ }
    renameSync(tmp, this.path); // atomic on same filesystem
  }
}

/**
 * Supabase-backed store interface (draft). Maps collections to the tables in
 * migrations/. TODO-verify: implement with service-role REST from the phone
 * only through the authenticated queue/backend channel; the phone must never
 * hold the Supabase service-role key. Preferred path: backend/Worker mediates.
 */
export class SupabaseStore {
  constructor() { throw new Error('SupabaseStore chưa được nối (TODO-verify) — dùng FileStore trên điện thoại'); }
}
