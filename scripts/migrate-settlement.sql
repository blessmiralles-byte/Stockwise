-- Settling a purchase order without a vendor invoice. Safe to run more than once.
--
-- Some purchases never get a vendor invoice: someone pays and is reimbursed,
-- it goes on the company card, or it comes out of petty cash. These two
-- columns say how an order was settled; the amount, date and reference stay
-- in supplier_invoice_amount / _date / _no as for an invoice.
-- See src/lib/settlement.ts.

alter table public.purchase_orders
  add column if not exists settlement_method text,
  add column if not exists settled_to text;

-- null (older rows) means an ordinary vendor invoice.
alter table public.purchase_orders drop constraint if exists purchase_orders_settlement_method_check;
alter table public.purchase_orders
  add constraint purchase_orders_settlement_method_check
  check (settlement_method is null or settlement_method in ('invoice', 'reimbursement', 'company_card', 'cash', 'other'));

-- Check: should list both columns.
select column_name, data_type from information_schema.columns
where table_schema = 'public' and table_name = 'purchase_orders' and column_name in ('settlement_method', 'settled_to');
