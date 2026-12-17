-- Locket Studio Zalo bot — paid orders (30.000đ/year, 60.000đ/lifetime)
-- + SePay auto-bank matching. DRAFT ONLY: do not run without owner
-- approval, a live-schema check, and a backup.
-- Applies AFTER 202612160005_zalo_bot.sql + 202612160006_zalo_bot_admin.sql.
-- Idempotent. Code degrades gracefully before this runs: bot paid orders
-- fail with NOT_INSTALLED and the bot falls back to contact-admin.
--
-- What this does:
-- 1. shop_orders amount CHECK: web prices stay (trial 0 / year 20000 /
--    lifetime 45000); Zalo-source orders may use bot prices
--    (year 30000 / lifetime 60000). Nothing else can use the bot prices.
-- 2. shop_orders: payment_claimed_at, paid_via, reject_reason,
--    sepay_invoice_number, sepay_checkout_url (all nullable).
-- 3. sepay_transactions: every SePay webhook/IPN stored once, idempotent
--    by sepay_transaction_id; unmatched/wrong-amount rows stay for admin.
-- 4. zalo_command_queue type CHECK widened with 'customer_message'
--    (server -> bot -> customer notices) and 'unlink' (admin unlink
--    already enqueues this from the bot handler's expectation).
begin;

alter table public.shop_orders drop constraint if exists shop_orders_retail_amount;
alter table public.shop_orders add constraint shop_orders_retail_amount check (
  (product_id = 'trial' and amount = 0)
  or (product_id = 'year' and amount = 20000 and coalesce(source, 'web') <> 'zalo')
  or (product_id = 'lifetime' and amount = 45000 and coalesce(source, 'web') <> 'zalo')
  or (product_id = 'year' and amount = 30000 and source = 'zalo')
  or (product_id = 'lifetime' and amount = 60000 and source = 'zalo')
);

alter table public.shop_orders add column if not exists payment_claimed_at timestamptz;
alter table public.shop_orders add column if not exists paid_via text
  check (paid_via is null or paid_via in ('sepay_webhook', 'sepay_ipn', 'admin_manual'));
alter table public.shop_orders add column if not exists reject_reason text
  check (reject_reason is null or length(reject_reason) <= 300);
alter table public.shop_orders add column if not exists provider_order_code text;
alter table public.shop_orders add column if not exists sepay_invoice_number text;
alter table public.shop_orders add column if not exists sepay_checkout_url text;

create table if not exists public.sepay_transactions (
  id uuid primary key default gen_random_uuid(),
  -- SePay transaction id (bank webhook) or IPN transaction/order id.
  -- Unique = webhook redelivery can never process twice.
  sepay_transaction_id text not null unique,
  channel text not null check (channel in ('webhook', 'ipn')),
  amount integer,
  content text,
  order_code text,
  order_id uuid references public.shop_orders(id) on delete set null,
  status text not null default 'unmatched'
    check (status in ('matched', 'unmatched', 'review')),
  detail text check (detail is null or length(detail) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists sepay_transactions_created_idx
  on public.sepay_transactions(created_at desc);
create index if not exists sepay_transactions_status_idx
  on public.sepay_transactions(status, created_at desc);
alter table public.sepay_transactions enable row level security;
revoke all on public.sepay_transactions from public, anon, authenticated;
grant select, insert, update on public.sepay_transactions to service_role;

alter table public.zalo_command_queue drop constraint if exists zalo_command_queue_type_check;
alter table public.zalo_command_queue add constraint zalo_command_queue_type_check
  check (type in ('request_qr','config_sync','takeover','return_to_bot','test_send',
                  'notification_event','logout','pause_customer','resume_customer',
                  'unlink','customer_message'));

commit;
notify pgrst, 'reload schema';
-- Safe-apply notes:
-- 1. Back up first; confirm migrations 005 + 006 already ran.
-- 2. No secrets in this file. SePay keys live only in server env
--    (SEPAY_API_KEY, SEPAY_MERCHANT_ID, SEPAY_SECRET_KEY, SEPAY_IPN_SECRET).
-- 3. Until this runs, paid bot orders cannot be created (amount CHECK)
--    and customer_message commands are rejected by the queue CHECK;
--    both paths degrade to contact-admin / status-check wording.
