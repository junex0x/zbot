// Service wiring. Mock mode is the default when backend env is absent:
// no Zalo login, no real messages, in-memory mocks everywhere.
// Real mode (Termux on the owner's phone, outbound-only):
//   BOT_MODE=zca            real zca-js adapter (QR via admin channel)
//   BOT_BACKEND_URL         customer-web bot API base (signed contract)
//   BOT_ADMIN_URL           admin Worker queue base (Bearer contract)
//   ZALO_BOT_TOKEN          scoped bot token (phone only, never logged)
// Provider/master keys never reach the phone.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, normalizeAdminConfigOverrides } from './config/config.mjs';
import { FileStore, MemoryStore } from './store/store.mjs';
import { MockAdapter, PerUserQueue, acquireLock, createAttachmentDownloader } from './adapter/adapter.mjs';
import { ZcaJsAdapter } from './adapter/zca.mjs';
import { MockBackend, HttpBackendClient } from './business/backend.mjs';
import { ConversationEngine } from './conversation/engine.mjs';
import { NotificationQueue } from './notifications/notifications.mjs';
import { MockQueueClient, HttpQueueClient, Poller, StatusReporter } from './polling/poller.mjs';
import { ManagementHandler } from './src/management/handler.mjs';
import { MockManagementBackend, HttpManagementBackend } from './src/management/backend-client.mjs';
import { createLogger } from './util.mjs';

export function createBot({
  config: configOverrides = {}, store, adapter, backend, queueClient, logger,
  now, sleepFn, pollAttempts, pollDelayMs,
  management, managementBackend, downloader,
} = {}) {
  const theStore = store ?? new MemoryStore();
  // One shared config object for engine + management + notifications;
  // config_sync replaces it everywhere at once (see Poller.onConfigSync).
  // A previously synced admin config persisted in the store is reloaded on
  // restart (explicit bootstrap overrides still win on top of it).
  let syncedOverrides = {};
  try {
    const saved = theStore.get('configOverrides', 'current');
    if (saved && typeof saved === 'object') {
      syncedOverrides = normalizeAdminConfigOverrides(saved);
      loadConfig(syncedOverrides); // validate before trusting persisted config
    }
  } catch {
    syncedOverrides = {};
    (logger ?? createLogger()).warn('Cấu hình đã đồng bộ lưu trong máy không hợp lệ, dùng cấu hình mặc định');
  }
  const holder = {
    config: loadConfig({ ...syncedOverrides, ...configOverrides }),
  };
  const theAdapter = adapter ?? new MockAdapter();
  const theBackend = backend ?? new MockBackend();
  const theLogger = logger ?? createLogger();
  const notifications = new NotificationQueue({
    store: theStore, config: holder.config, adapter: theAdapter, logger: theLogger, now,
  });
  const engine = new ConversationEngine({
    store: theStore, config: holder.config, backend: theBackend, notifications,
    logger: theLogger, now, sleepFn, pollAttempts, pollDelayMs,
  });

  // Management module: menu item 3 + in-bot personalization. Backend is the
  // HTTP management client when the core backend is HTTP, otherwise a mock
  // whose ownership follows the core store links (links are only created
  // after verification, so mock permission mirrors reality).
  let theManagementBackend = managementBackend ?? null;
  let syncOwners = null;
  if (!management && !theManagementBackend) {
    if (theBackend instanceof HttpBackendClient) {
      theManagementBackend = new HttpManagementBackend({ client: theBackend.client });
    } else {
      theManagementBackend = new MockManagementBackend();
      syncOwners = (zaloUserId) => theManagementBackend.syncOwnersForUser(
        zaloUserId, engine.linksFor(zaloUserId).map((l) => l.username));
    }
  }
  const theDownloader = downloader ?? createAttachmentDownloader({
    allowedHosts: () => holder.config.attachmentHosts ?? [],
  });
  const theManagement = management ?? new ManagementHandler({
    backend: theManagementBackend,
    config: holder.config,
    linksFor: (zaloUserId) => engine.linksFor(zaloUserId),
    logger: theLogger,
    now,
    downloader: theDownloader,
    onLinkMore: (zaloUserId) => engine.startLink(zaloUserId),
    onUnlink: (zaloUserId, username) => engine.startUnlink(zaloUserId, username),
    onActivateAnother: (zaloUserId) => engine.startActivation(zaloUserId),
    onSelectUsername: (zaloUserId, username) => engine.rememberUsername(zaloUserId, username),
    onUseGroup: (zaloUserId, group) => engine.rememberGroup(zaloUserId, group),
  });
  engine.management = theManagement;
  engine.syncManagementOwners = syncOwners;

  const status = new StatusReporter({ adapter: theAdapter, notifications, now });
  const poller = new Poller({
    store: theStore, queueClient: queueClient ?? new MockQueueClient(),
    adapter: theAdapter, engine, notifications, status, logger: theLogger, now,
    management: theManagement,
    onConfigSync: (next) => { holder.config = next; },
  });
  const perUser = new PerUserQueue();

  // Conversation activity reporting to the admin queue: the existing event
  // path does not dedupe (reportEvent mints a fresh eventId per call), so
  // throttle here — report only when step / managed username / display
  // name changes for that customer. Payload never carries message text.
  const lastConversationReport = new Map(); // zaloUserId -> {key, displayName}
  function reportConversation(event) {
    if (!event?.zaloUserId || event.isOwn || event.isGroup) return;
    const mgmt = theManagement.sessionInfo?.(event.zaloUserId) ?? null;
    const conv = engine.conv(event.zaloUserId);
    const step = mgmt?.step ?? conv?.step ?? 'menu';
    const managedUsername = mgmt?.username ?? conv?.managedUsername
      ?? engine.knownUsername(event.zaloUserId) ?? null;
    const prev = lastConversationReport.get(event.zaloUserId);
    const displayName = event.displayName ?? prev?.displayName ?? null;
    const key = [step, managedUsername ?? '', displayName ?? ''].join('|');
    if (prev?.key === key) return;
    lastConversationReport.set(event.zaloUserId, { key, displayName });
    // Fire-and-forget: reporting must never delay or break the chat reply.
    poller.reportEvent('conversation', {
      zaloUserId: event.zaloUserId, displayName, managedUsername, step,
    }).catch(() => {});
  }

  /** Inbound private message -> ordered handling -> replies via adapter.
   * Routing (pause/takeover/management-first/menu fallthrough) lives in
   * ConversationEngine.handle so direct engine calls behave identically. */
  async function handleEvent(event) {
    return perUser.run(event.zaloUserId, async () => {
      status.markEvent();
      const replies = await engine.handle(event);
      for (const text of replies) await theAdapter.sendText(event.zaloUserId, text);
      reportConversation(event);
      await notifications.flush().catch(() => {}); // notification failure never breaks chat/orders
      return replies;
    });
  }
  theAdapter.onMessage(handleEvent);
  theAdapter.onStateChange((state) => {
    if (state === 'lost' || state === 'needs-relogin') {
      notifications.enqueue('disconnect', { status: state });
    }
  });

  return {
    get config() { return holder.config; },
    store: theStore, adapter: theAdapter, backend: theBackend,
    management: theManagement, managementBackend: theManagementBackend,
    downloader: theDownloader,
    engine, notifications, poller, status, handleEvent, logger: theLogger,
  };
}

/** Minimal .env reader (values on the phone only, never logged).
 * Existing process env wins. */
export function loadDotEnv(path = '.env', env = process.env) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || line.trimStart().startsWith('#')) continue;
    const [, name, raw] = match;
    if (env[name] !== undefined) continue;
    env[name] = raw.replace(/^(['"])(.*)\1$/, '$2');
  }
}

export function configOverridesFromEnv(env = process.env) {
  const overrides = {};
  if (env.CUSTOMER_SITE_URL) overrides.customerSiteUrl = env.CUSTOMER_SITE_URL;
  if (env.ADMIN_CONTACT_URL) overrides.adminContactUrl = env.ADMIN_CONTACT_URL;
  if (env.NOTIFICATION_RECIPIENT_ID) overrides.notificationRecipientId = env.NOTIFICATION_RECIPIENT_ID;
  if (env.ATTACHMENT_HOSTS) {
    overrides.attachmentHosts = env.ATTACHMENT_HOSTS.split(',').map((h) => h.trim()).filter(Boolean);
  }
  if (env.SESSION_TTL_MS && Number(env.SESSION_TTL_MS) > 0) {
    overrides.sessionTtlMs = Number(env.SESSION_TTL_MS);
  }
  return overrides;
}

async function main() {
  loadDotEnv(process.env.BOT_ENV_FILE ?? '.env');
  const env = process.env;
  const mode = (env.BOT_MODE ?? 'mock').trim();
  if (!['mock', 'zca'].includes(mode)) {
    console.error(`BOT_MODE không hợp lệ: ${mode} (chỉ nhận mock hoặc zca). Dừng.`);
    process.exit(1);
  }
  const dataDir = env.BOT_DATA_DIR ?? './data';
  const sessionDir = env.ZALO_SESSION_DIR ?? './session';
  const token = (env.ZALO_BOT_TOKEN || '').trim();
  const backendUrl = (env.BOT_BACKEND_URL || '').trim();
  const adminUrl = (env.BOT_ADMIN_URL || '').trim();
  // Real Zalo + mock backend would send fabricated success messages to
  // real customers. Refuse to start instead.
  if (mode === 'zca' && (!backendUrl || !adminUrl || !token)) {
    console.error('BOT_MODE=zca cần đủ BOT_BACKEND_URL, BOT_ADMIN_URL và ZALO_BOT_TOKEN. Dừng để tránh trả lời khách bằng dữ liệu mock.');
    process.exit(1);
  }

  // Mock mode when env is absent: existing local behavior, no network.
  const backend = backendUrl && token
    ? new HttpBackendClient({ baseUrl: backendUrl, token })
    : new MockBackend();
  const queueClient = adminUrl && token
    ? new HttpQueueClient({ baseUrl: adminUrl, token })
    : new MockQueueClient();
  if ((backendUrl || adminUrl) && !token) {
    console.error('Thiếu ZALO_BOT_TOKEN nên backend/hàng đợi vẫn chạy mock.');
  }

  let lock = null;
  let adapter;
  if (mode === 'zca') {
    adapter = new ZcaJsAdapter({ sessionDir, logger: createLogger() });
  } else {
    lock = acquireLock(sessionDir);
    if (!lock) { console.error('Đã có một tiến trình bot đang chạy (khóa listener). Dừng.'); process.exit(1); }
    adapter = new MockAdapter();
  }

  const bot = createBot({
    config: configOverridesFromEnv(env),
    store: new FileStore(join(dataDir, 'bot-state.json')),
    adapter, backend, queueClient,
  });
  console.log(`Locket Zalo bot chạy ở chế độ ${mode}. Poll hàng đợi ra ngoài, không mở cổng vào.`);
  if (mode === 'mock') console.log('Chế độ mock: không đăng nhập Zalo, không gửi tin thật.');
  if (backend instanceof MockBackend) console.log('Backend: mock (chưa cấu hình BOT_BACKEND_URL/ZALO_BOT_TOKEN).');
  if (queueClient instanceof MockQueueClient) console.log('Hàng đợi admin: mock (chưa cấu hình BOT_ADMIN_URL/ZALO_BOT_TOKEN).');

  if (mode === 'zca') {
    const { connected, needsQr } = await adapter.connect();
    console.log(connected
      ? 'Đã kết nối Zalo bằng phiên đã lưu.'
      : 'Chưa có phiên Zalo: vào admin bấm yêu cầu QR để đăng nhập.');
    if (needsQr) bot.status.lastError = 'needs-relogin';
  }

  const pollMs = Number(env.POLL_INTERVAL_MS) > 0 ? Number(env.POLL_INTERVAL_MS) : 15000;
  const heartbeatMs = Number(env.HEARTBEAT_INTERVAL_MS) > 0 ? Number(env.HEARTBEAT_INTERVAL_MS) : 30000;
  const tick = async () => { await bot.poller.pollOnce(); await bot.notifications.flush().catch(() => {}); };
  await tick();
  setInterval(tick, pollMs);
  setInterval(() => bot.poller.heartbeat(), heartbeatMs);
  await bot.poller.heartbeat();
  const shutdown = () => {
    adapter.disconnect?.().catch(() => {});
    lock?.release();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
