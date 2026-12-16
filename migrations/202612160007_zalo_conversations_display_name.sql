-- Locket Studio Zalo bot — conversation display name. DRAFT ONLY: do not run
-- without owner approval, a live-schema check, and a backup first.
-- Applies AFTER 202612160005_zalo_bot.sql and 202612160006_zalo_bot_admin.sql.
-- Idempotent: safe to run more than once.
--
-- Why: the bot now reports conversation activity to the admin queue
-- (event type 'conversation' with payload {zaloUserId, displayName,
-- managedUsername, step}) so the admin "Bot Zalo" section can list real
-- conversations and show who is who. The Zalo display name needs a column.
-- The admin code already tolerates this column being absent (the upsert
-- retries without display_name and the list select falls back), so the
-- section works before this migration runs; running it only adds the
-- display name to the list.
begin;

alter table public.zalo_conversations
  add column if not exists display_name text;

comment on column public.zalo_conversations.display_name is
  'Zalo display name reported by the bot (best effort, may be null).';

commit;
