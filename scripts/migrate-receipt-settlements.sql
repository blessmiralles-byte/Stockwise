-- ============================================================================
-- Stocked — settling goods received WITHOUT a purchase order
-- Paste the whole file into the Supabase SQL editor and run it once. Safe to re-run.
-- ============================================================================
--
-- A purchase order records how it was paid on the order itself
-- (migrate-settlement.sql). Goods received with no order (a store run logged
-- as a plain receipt) had nowhere to say so: they sat in GR/IR Clearing for
-- ever. One row here per such receipt says how it was paid — vendor invoice,
-- reimbursement, company card, cash or other. See src/lib/settlement.ts and
-- src/lib/receipt-settlements.ts.
--
-- Server only: RLS is on with no policy, so the public key can't read it.

BEGIN;

CREATE TABLE IF NOT EXISTS public.receipt_settlements (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid        NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  -- The goods receipt (a posted 'purchase' movement). One settlement each.
  transaction_id  uuid        NOT NULL UNIQUE REFERENCES public.inventory_transactions(id) ON DELETE CASCADE,
  method          text        NOT NULL CHECK (method IN ('invoice', 'reimbursement', 'company_card', 'cash', 'other')),
  settled_to      text,                       -- who is reimbursed / which card / how it was paid
  reference       text,                       -- invoice or receipt number
  settled_on      date        NOT NULL,       -- invoice date, or the day it was paid
  amount          numeric(14, 2) NOT NULL CHECK (amount >= 0),
  created_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_receipt_settlements_org ON public.receipt_settlements(org_id, settled_on);

ALTER TABLE public.receipt_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.receipt_settlements FROM anon, authenticated;

-- purge_organization: the cascades above remove these with the receipt or the organization.

INSERT INTO public.schema_migrations (name, applied_by, notes)
SELECT 'migrate-receipt-settlements.sql', 'manual', 'receipt_settlements: how goods received without a PO were paid'
WHERE NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE name = 'migrate-receipt-settlements.sql');

COMMIT;

SELECT 'receipt_settlements ready' AS result,
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.receipt_settlements'::regclass) AS rls_on;
