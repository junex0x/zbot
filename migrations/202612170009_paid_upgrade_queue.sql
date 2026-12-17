-- Locket Studio Zalo bot — paid-order upgrade queue.
-- Owner model 2026-12-17: confirmed payment (30.000đ year / 60.000đ
-- lifetime) auto-activates the 24-hour Gold package immediately; the
-- owner manually upgrades to the purchased package later. The
-- purchased package (shop_orders.product_id) is admin-only and is
-- never shown on the customer web.
-- DRAFT ONLY: do not run without owner approval, a live-schema check,
-- and a backup. Applies AFTER 202612170008_paid_orders_sepay.sql.
-- Idempotent. Code degrades gracefully before this runs: completed
-- paid orders are treated as waiting for upgrade, and marking an
-- upgrade done asks the owner to run this migration first.
begin;

alter table public.shop_orders add column if not exists upgrade_status text
  check (upgrade_status is null
    or upgrade_status in ('pending_upgrade', 'upgraded'));
alter table public.shop_orders add column if not exists paid_at timestamptz;
alter table public.shop_orders add column if not exists upgraded_at timestamptz;
alter table public.shop_orders add column if not exists activated_expires_at timestamptz;

-- Existing completed Zalo paid orders are waiting for manual upgrade.
update public.shop_orders
set upgrade_status = 'pending_upgrade'
where source = 'zalo' and product_id in ('year', 'lifetime')
  and state = 'completed' and upgrade_status is null;

create index if not exists shop_orders_upgrade_queue_idx
  on public.shop_orders(upgrade_status, paid_at)
  where upgrade_status = 'pending_upgrade';

commit;
notify pgrst, 'reload schema';
-- Safe-apply notes:
-- 1. Back up first; confirm migration 202612170008 already ran.
-- 2. No secrets in this file.
