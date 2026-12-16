-- Locket Studio Zalo bot — admin/queue additions. DRAFT ONLY: do not run
-- without owner approval, a live-schema check, and a backup.
-- Applies AFTER 202612160005_zalo_bot.sql (bot core draft). Idempotent.
-- Adds: command dedupe/attempts + logout/pause/resume command types,
-- notification dedupe/error, bot status last_error, conversation pause,
-- audit detail (masked reason only, never secrets/message bodies).
begin;

alter table public.zalo_command_queue add column if not exists dedupe_key text;
alter table public.zalo_command_queue add column if not exists attempts integer not null default 0;
create unique index if not exists zalo_command_queue_dedupe_idx
  on public.zalo_command_queue(dedupe_key) where dedupe_key is not null;
alter table public.zalo_command_queue drop constraint if exists zalo_command_queue_type_check;
alter table public.zalo_command_queue add constraint zalo_command_queue_type_check
  check (type in ('request_qr','config_sync','takeover','return_to_bot','test_send',
                  'notification_event','logout','pause_customer','resume_customer'));

alter table public.zalo_notifications add column if not exists dedupe_key text;
alter table public.zalo_notifications add column if not exists last_error text;
create unique index if not exists zalo_notifications_dedupe_idx
  on public.zalo_notifications(dedupe_key) where dedupe_key is not null;

alter table public.zalo_bot_status add column if not exists last_error text;
alter table public.zalo_conversations add column if not exists paused boolean not null default false;
alter table public.zalo_audit add column if not exists detail text
  check (detail is null or length(detail) <= 300);

commit;
-- Safe-apply notes:
-- 1. Confirm 202612160001 ran (or run both in order) after checking the live
--    schema; which migrations already ran is UNKNOWN from source.
-- 2. Back up first. This draft only adds columns/indexes and widens a CHECK.
-- 3. RLS/service-role-only posture is inherited from 202612160001; no new
--    tables here, so no new grants. The phone never gets service_role: it
--    uses the Worker /api/bot/* endpoints with a narrow-scope bot token
--    (env ZALO_BOT_TOKEN_SHA256 holds only the token's SHA-256 hash).
-- 4. Customer-web order events insert into zalo_notifications with
--    dedupe_key 'web:<order_id>:<event_type>' (ignore-duplicates), so the
--    unique index above is what makes emission idempotent.
