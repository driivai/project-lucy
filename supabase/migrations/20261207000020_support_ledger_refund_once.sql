-- A refund is subtracted from the donations ledger at most once per Stripe refund id, not once per
-- webhook event: two events that both report the same refund succeeding (refund.created and
-- refund.updated, or a repeated refund.updated) must not each add a negative row.
--
--   stripe_refund_id   the Refund object's id (re_... or pyr_...), set on refund rows only; null
--                      for gifts. It names a Stripe object, not a person: it can only be looked up
--                      with the Stripe account's secret API key, which the app does not hold.
--   unique index       at most one subtraction (amount < 0) and one add-back (amount > 0, when a
--                      succeeded refund later fails or is canceled) per refund id.
--
-- Grants are unchanged: the table stays service_role only (20261207000010).

alter table public.support_ledger
  add column stripe_refund_id text
    check (stripe_refund_id is null or stripe_refund_id ~ '^(re|pyr)_[A-Za-z0-9_]{1,250}$');

create unique index support_ledger_refund_once_idx
  on public.support_ledger (stripe_refund_id, (amount_cents > 0))
  where stripe_refund_id is not null;
