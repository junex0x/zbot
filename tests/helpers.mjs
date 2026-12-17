import { createBot } from '../service/index.mjs';
import { MockBackend } from '../service/business/backend.mjs';
import { MemoryStore } from '../service/store/store.mjs';
import { createLogger } from '../service/util.mjs';

let seq = 0;
export function makeBot({ config = {}, backendOpts = {}, store, adapter, queueClient, now, backend, managementBackend, downloader } = {}) {
  const logs = [];
  const bot = createBot({
    config: { notificationRecipientId: 'owner-1', ...config },
    store: store ?? new MemoryStore(),
    adapter, queueClient, managementBackend, downloader,
    backend: backend ?? new MockBackend(backendOpts),
    logger: createLogger((l) => logs.push(l)),
    now, sleepFn: async () => {}, pollDelayMs: 0,
  });
  bot.logs = logs;
  bot.say = async (user, text, extra = {}) => {
    seq += 1;
    return bot.engine.handle({ eventId: `ev_${seq}`, zaloUserId: user, text, ...extra });
  };
  bot.activate = async (user, username) => {
    await bot.say(user, 'menu');
    await bot.say(user, 'dùng thử'); // keyword works on both homes
    const linked = bot.engine.linksFor(user);
    if (linked.length) {
      const idx = linked.findIndex((l) => l.username === username);
      await bot.say(user, idx >= 0 ? String(idx + 1) : String(linked.length + 1));
      if (idx < 0) await bot.say(user, username);
    } else {
      await bot.say(user, username);
    }
    return bot.say(user, '1'); // confirm
  };
  return bot;
}
export const join = (replies) => replies.join('\n');
