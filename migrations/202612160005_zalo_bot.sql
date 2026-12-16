-- Locket Studio Zalo bot — DRAFT migration. DO NOT RUN without owner approval,
-- a live-schema check, and a backup. Idempotent where possible.
-- Reuses existing tables: portal_accounts (username/access code), shop_orders
-- (trial/year/lifetime, state pending/paid/processing/review/completed/
-- cancelled), partner_trials, portal_access_links. This draft only ADDS
-- bot-specific tables + a nullable source link on shop_orders.
-- Phone (Termux) never holds service-role/provider keys: it polls the queue
-- tables through an authenticated server endpoint (Worker/backend mediates).
begin;

-- Bot config (admin-editable content; validated app-side, no secrets/code).
create table if not exists public.zalo_bot_config (
  id text primary key default 'current',
  config jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

-- Verified link Zalo user ID <-> Locket username. Created only after a
-- verified completion or access-code verification; never overwritten by
-- merely entering a username (unique username = one Zalo owner).
create table if not exists public.zalo_links (
  zalo_user_id text not null,
  username text not null check (username = lower(username) and length(username) between 1 and 100),
  account_id uuid references public.portal_accounts(id) on delete set null,
  method text not null check (method in ('trial-order','access-code','admin-exception')),
  verified_at timestamptz not null default now(),
  last_verified_at timestamptz not null default now(),
  primary key (zalo_user_id, username),
  unique (username)
);
create index if not exists zalo_links_user_idx on public.zalo_links(zalo_user_id);

-- Conversation state per Zalo user (operation session; orders live separately).
create table if not exists public.zalo_conversations (
  zalo_user_id text primary key,
  step text not null default 'menu',
  data jsonb not null default '{}'::jsonb,
  managed_username text,
  step_token bigint not null default 0,
  expires_at timestamptz,
  takeover boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Order source link: which Zalo user an order came from. Nullable so web /
-- partner orders are unaffected. Bot orders still go through shop_orders
-- claim/fulfilment (or the Phase 3 issuance path) server-side.
alter table public.shop_orders add column if not exists source text
  check (source in ('web','zalo','partner','admin'));
alter table public.shop_orders add column if not exists zalo_user_id text;
create index if not exists shop_orders_zalo_idx
  on public.shop_orders(zalo_user_id, created_at desc) where zalo_user_id is not null;

-- Bot-side order mirror for idempotency across restarts/offline gaps.
create table if not exists public.zalo_orders (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  client_request_id text not null,
  zalo_user_id text not null,
  username text not null,
  package_code text not null default 'trial_24h',
  price integer not null default 0,
  status text not null default 'pending'
    check (status in ('pending','pending_approval','processing','review','completed','failed','cancelled','expired')),
  shop_order_id uuid references public.shop_orders(id) on delete set null,
  code text,
  expires_at timestamptz,
  attempts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists zalo_orders_user_idx on public.zalo_orders(zalo_user_id, created_at desc);
create index if not exists zalo_orders_username_pending_idx
  on public.zalo_orders(username) where status in ('pending','pending_approval','processing','review');

-- Dedupe: inbound Zalo events + polled admin commands (at-least-once delivery).
create table if not exists public.zalo_processed_events (
  event_id text primary key,
  processed_at timestamptz not null default now()
);
create table if not exists public.zalo_command_queue (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('request_qr','config_sync','takeover','return_to_bot','test_send','notification_event')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','acked','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  acked_at timestamptz
);
create index if not exists zalo_command_queue_pending_idx
  on public.zalo_command_queue(created_at) where status = 'pending';

-- Transient QR for admin login: short expiry, admin-only, deleted after use.
-- Store only via the authenticated channel; never log the payload.
create table if not exists public.zalo_transient_qr (
  id text primary key default 'current',
  qr_payload text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- Heartbeat/status for honest admin display (last-seen, offline state).
create table if not exists public.zalo_bot_status (
  id text primary key default 'current',
  connection text not null default 'disconnected',
  offline boolean not null default true,
  last_seen_at timestamptz,
  last_event_at timestamptz,
  queued_notifications integer not null default 0,
  version text,
  updated_at timestamptz not null default now()
);

-- Owner notification queue (bounded retry app-side).
create table if not exists public.zalo_notifications (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  payload jsonb not null default '{}'::jsonb, -- safe fields only, no secrets
  status text not null default 'queued' check (status in ('queued','sent','failed')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists zalo_notifications_queued_idx
  on public.zalo_notifications(created_at) where status = 'queued';

create table if not exists public.zalo_support_requests (
  id uuid primary key default gen_random_uuid(),
  zalo_user_id text not null,
  username text,
  order_id uuid references public.zalo_orders(id) on delete set null,
  body text not null check (length(body) between 1 and 1000),
  status text not null default 'open' check (status in ('open','taken_over','closed')),
  created_at timestamptz not null default now()
);
create index if not exists zalo_support_open_idx
  on public.zalo_support_requests(created_at desc) where status = 'open';

-- Audit (no secrets, no message bodies, no codes/QR).
create table if not exists public.zalo_audit (
  id uuid primary key default gen_random_uuid(),
  action text not null,
  zalo_user_id text,
  username text,
  created_at timestamptz not null default now()
);
create index if not exists zalo_audit_time_idx on public.zalo_audit(created_at desc);

-- RLS: service-role only, like the existing portal/shop tables.
do $$
declare t text;
begin
  foreach t in array array['zalo_bot_config','zalo_links','zalo_conversations',
    'zalo_orders','zalo_processed_events','zalo_command_queue','zalo_transient_qr',
    'zalo_bot_status','zalo_notifications','zalo_support_requests','zalo_audit']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

commit;
-- Safe-apply notes:
-- 1. Confirm live schema first (which migrations already ran is UNKNOWN from source).
-- 2. Back up before applying; this draft only adds tables/nullable columns.
-- 3. shop_orders amount CHECK hard-codes web prices (trial 0 / year 20000 /
--    lifetime 45000 in phase2) — bot paid packages never create shop orders,
--    so bot prices (30000/60000) need no constraint change.
-- 4. partner_trials.username is unique forever; bot trial issuance must go
--    through the server claim path, not a direct insert bypassing it.
